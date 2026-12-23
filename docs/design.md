# Design

The main decisions, how the program deals with failures, and what it does not do. The [README](../README.md) covers how to run it and where to start reading.

## Goals

- It runs on a laptop with one command and no services, and on many machines with the same code.
- Large folders do not fill the memory.
- A video that breaks ffmpeg, a crashed worker or a lost connection does not affect the other videos.
- You can stop it and run it again without losing or repeating finished work.
- You can look up afterwards what failed and why.

An API, a web page and Kubernetes manifests are out of scope.

## Main decisions

**A queue between scanner and workers.** A single process is limited to one machine.

**BullMQ on Redis.** It provides retries with growing pauses and gives the jobs of a crashed worker to another one. It can also run on Postgres, which would save a service, but its Redis version has been in use for much longer.

**Postgres everywhere.** `thumbs run` embeds it with PGlite, so there is one schema and one set of queries.

**No "processing" status in the database.** The queue knows which worker has which video. A status would be wrong after every crash.

**Rescanning instead of file system events.** Events are unreliable on network drives and get lost while the program is not running, so full scans would be needed anyway.

**Nothing is deleted automatically.** A disconnected drive looks like an empty folder.

**No framework.** Classes get their dependencies through the constructor, and `setup/` connects them.

A database belongs to one source folder, because scanning a second one into it would mark all videos of the first as missing. The first scan saves the path, and later commands refuse another one unless `--relocate` says that the folder has moved. Every worker needs the folder at the same path. Several source folders can share one Redis, each with its own database and queue.

## Scaling

Workers have only Redis, Postgres, the source folder and the storage in common, so you add capacity by starting more of them. ffmpeg does nearly all of the work. I expect the drive with the videos to become the first limit, but have not measured it with many machines.

One scanner is enough. On a laptop with a local disk, scanning 100,000 finished videos again takes 4.5 seconds.

## Interfaces

The assignment describes a file system and an ffmpeg process, and allows changing both.

`FileSystemInterface` is asynchronous, because a synchronous call to a slow drive would block the whole process. `listFiles` became `listDirectory`, which returns the entries of one folder one by one, so a large library never has to fit into memory. `openFile` became `getFileInfo`, which returns `null` if the file is gone.

`ThumbnailProcessInterface` has the same three methods as in the assignment. The function that starts it takes a list of images and widths instead of one output path. `BestFrameProcess` implements it with `ffprobe` and several `ffmpeg` runs, and `kill()` stops whichever is running.

Storage and queue have interfaces too: S3 or local disk, Redis or memory. An implementation throws `UnavailableException` when its service is down, and the workers wait.

## Scanning

1. List one folder at a time. Links are skipped, since they could form loops, and so is the output folder.
2. Read size and modified time of 16 files at once. On a network drive, nearly all of this time is spent waiting.
3. Record the videos in batches of 500. New and changed ones become `pending`. Unchanged ones are only read, because updating a timestamp wrote 66 MB per scan of 100,000 videos.
4. Queue the `pending` videos, and finished ones that lack a requested width. The scan pauses while more than 10,000 jobs are waiting, to limit the memory Redis needs.
5. After a complete scan, mark videos that were not seen as missing.

A subfolder that cannot be read is logged and skipped, and its videos are not marked as missing. If the source folder itself cannot be read, the scan stops.

`--watch` repeats the scan after a pause. Files changed in the last 10 seconds wait for the next round, since they may still be copying. `--verify` also restores thumbnails that are missing from the storage.

The job ID is a hash of path, size, modified time and widths, so overlapping scans cannot queue the same version twice. If a worker finishes a video just before a scan queues it, the next worker skips the job.

## Processing a video

1. Record the start of an attempt, together with the names of the files to come. After a crash, the attempt still counts and `prune` can find the files.
2. Stop if the video is already finished, is gone or has changed since it was queued. The next scan takes care of a new version.
3. Let ffmpeg write into a temporary folder. It has to exit with 0 and leave an image in every width that is not empty.
4. Store the images. The video is checked again before each one, so that an old version is not stored.
5. Mark the video as `done`.

A crash between the last two steps means that the job runs again and overwrites the images with the same ones.

`trips/a.mp4` becomes `trips/a.mp4.640.jpg`. The name keeps `.mp4` to avoid a conflict with `trips/a.mov`.

### Several sizes

One job creates all widths, and each ffmpeg run writes all of them at once, because reading the video is the expensive part. For a frame of a 4K video, one width took 159 ms, three widths took 164 ms, and three separate runs took 482 ms. All sizes also show the same frame this way.

The job contains the widths, so workers with different settings still create the same files. The database keeps the widths of each video, so a scan knows what is missing without asking the storage. It also keeps the name of every stored file, so that `prune` finds old widths once the video is gone.

### Choosing a frame

Videos often begin with a logo or a black screen, and all episodes of a series would get the same thumbnail. `BestFrameProcess` therefore looks at 8 spots between 10% and 80% of the video and keeps the frame with the best score. The end is left out because of credits and spoilers.

```
score = visibility × detail² × (0.4 + 0.3 × contrast + 0.3 × colour)
```

| Part       | Measured by ffmpeg as               | Effect                                      |
| ---------- | ----------------------------------- | ------------------------------------------- |
| Visibility | Average brightness                  | Dark and overexposed frames lose            |
| Detail     | Entropy of the brightness           | Plain colours, title cards and credits lose |
| Contrast   | Range between dark and bright areas | Foggy frames score lower                    |
| Colour     | Average saturation                  | Colourful frames score higher               |

The weights were tuned by eye on 108 frames of real episodes.

At each spot, ffmpeg takes the next key frame, which is stored as a complete image. Other frames store only changes, and ffmpeg would have to decode everything since the last key frame. For a 4K video, key frames take 1.5 seconds of CPU time instead of 46. If a short clip has no key frame after a spot, ffmpeg decodes the exact position.

The search stops after a quarter of the time limit with the best frame so far. If there is none, for example because the file is cut off, ffmpeg picks a typical frame from the first 100.

## When things go wrong

| Problem                                                         | Result                                                     |
| --------------------------------------------------------------- | ---------------------------------------------------------- |
| Corrupt video, or no picture in it                              | Fails at once, with the reason in `thumbs status`          |
| Any other error with one video                                  | Up to 3 attempts with growing pauses                       |
| ffmpeg takes longer than 2 minutes                              | Killed, counts as a failed attempt                         |
| Storage, database or source folder is down, or the disk is full | Workers wait. No video fails or loses an attempt           |
| A drive freezes                                                 | Calls get 30 seconds, then count as stuck                  |
| A worker crashes                                                | Another worker takes over its videos                       |
| One video crashes its worker again and again                    | Given up after 3 crashes                                   |
| Redis loses its data                                            | The next scan queues all unfinished videos again           |
| A worker is stopped                                             | Finishes active videos for 30 seconds, hands back the rest |

### Outages

An error counts as an outage if it would hit every video, such as a full disk, a lost connection or expired credentials. `OutageGuard` repeats the operation until it works, with up to 30 seconds between tries. `thumbs run` gives up after a minute (`MAX_OUTAGE_SECONDS`) and leaves the remaining videos `pending`. Workers and `--watch` keep waiting. This applies once they are running: a command that cannot reach a service when it starts exits with 2.

### Frozen drives

When a network drive disconnects, a file system call may never return, and a process reading from it survives even `SIGKILL`. `StuckOperationsTracker` counts both. Once there are as many as the worker has slots, it takes no more jobs until some return. A frozen call also blocks a normal exit, so the program then kills itself, with exit code 137.

### Crashes

Each attempt raises a counter in the database, and any recorded result resets it, so only crashes leave it raised. A crash also raises it for healthy videos running beside the bad one, so `CrashGuard` runs the last try of a video alone.

### Shutdown

If a video is not finished after 30 seconds, ffmpeg is killed and the job goes back to the queue without losing an attempt. ffmpeg runs in its own process group, because Ctrl+C in a terminal would otherwise stop it as well.

## Pruning

`thumbs prune` lists the thumbnails of videos that have been missing for 7 days, and `--apply` removes them. Because a disconnected drive looks the same as deleted videos, there are several checks:

- Only complete scans mark videos as missing, and a video that comes back is unmarked.
- If more than 10 videos and more than 10% of all are missing, nothing is removed without `--force`.
- An empty source folder always stops the command.
- Each video is looked up once more right before its thumbnails are removed.

Thumbnails in another storage than the current one are kept, and the command names that storage.

## Operation

- PGlite allows one process at a time, so commands take a lock in the data folder. The next command takes over a lock left by a crash. If it came from another host or container, you have to delete it by hand, because its process cannot be checked. Containers with the same host name look like one host, so they must not share a data folder.
- Workers serve `/metrics` for Prometheus, `/health/live` and `/health/ready` on port 9464. A second worker on the same machine needs another `METRICS_PORT`.
- S3 credentials also need permission to list the bucket. Without it, S3 answers 403 instead of 404 for a missing object, which looks like an outage.

## Testing

Unit tests replace the file system, the storage and ffmpeg with versions in memory, which can fail or hang on demand. The database is a real one, because PGlite also runs in memory.

Contract tests make sure that implementations behave the same. One suite runs against the memory queue and BullMQ, one against the local disk and S3, and one against PGlite and Postgres. A new storage has to pass the same suite.

Integration tests run the built program. Some use the real ffmpeg, for example to check which frame is chosen. Others use a fake one, and kill workers or cut the connection to S3 while it runs.

## Known limits

- A video replaced by one with the same size and modified time is not noticed. Detecting it would mean reading every video on every scan.
- A renamed video is processed again. Its old thumbnails stay until `prune`.
- Thumbnails of a width that is no longer requested stay as long as the video exists, and are not updated if it changes.
- Videos smaller than a requested width are enlarged.
- Some videos do not state their duration, and large widths then need a lot of memory. For one in 1080p, ffmpeg took 240 MB with the default widths and 1.1 GB with 3840.
- File names over 246 bytes fail on a local disk, and names that are not valid UTF-8 are skipped.
- Changing the output location does not move existing thumbnails. `--verify` creates them again in the new one, and you have to delete the old ones yourself.
- A killed process can leave files behind: `thumbs-*` in the system's temporary folder and `.thumbs-*.tmp` in the output folder.
- If a worker freezes just before storing an image and the video is replaced meanwhile, the old image can overwrite the new one.
- If a drive mounted inside the source folder has been disconnected for more than 7 days, `prune` treats its videos as deleted. Check that it is there before using `--apply`.

## Next steps

**Screen recordings.** The scoring suits films and series, because it prefers detailed, colourful frames. Work on a screen is mostly plain: in a simulated recording with 45 seconds of code and 15 seconds of a lock screen, the lock screen became the thumbnail. For recordings, I would

- choose the screen that is shown most of the time and skip lock screens and idle time, which only changes `BestFrameProcess` and `scoreFrame`,
- create a thumbnail every few minutes, because one image cannot summarise hours of work,
- blur passwords and messages before anything is stored.

**An API or a web page.** `VideoRepository` already has the queries for progress and failures.

**Kubernetes.** The image, health checks and shutdown are ready. The metric `thumbnails_waiting` can be used to scale the workers.
