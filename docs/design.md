# Design

What was decided and why, and what happens when things go wrong. The [README](../README.md) covers how to run the project and where to start reading.

## Goals

- One command produces real thumbnails on a laptop, with no services running.
- The same code runs as many workers behind a queue.
- Large folders do not fill the memory. A scan holds 500 videos at a time, plus one number for each video it has seen.
- Failing, hanging and crashing ffmpeg processes do no harm, and neither do crashing workers.
- Running it again is cheap and safe.
- "What failed, and why?" can be answered afterwards.

Left out on purpose: an API or web page, several sizes per video, Kubernetes manifests.

## Main decisions

- **A queue between scanner and workers.** A single process is limited to one machine. `thumbs run` keeps the simple case simple by using the same code with an in-memory queue.
- **BullMQ on Redis.** It provides retries, growing pauses and crash recovery. It could also run on Postgres, but Redis is its default and most proven backend.
- **Postgres in both setups.** `run` uses PGlite, which is Postgres embedded in the process, so there is one schema and one set of queries.
- **The queue decides who works on what, the database records what is known.** The database has no "processing" status, because it would be wrong after every crash.
- **Rescanning instead of file system events.** Events are unreliable on network drives and lost while the process is down, so full scans would be needed anyway.
- **Nothing is deleted automatically.** A disconnected drive looks like an empty folder.
- **No framework.** Classes receive what they need through constructors, and `commands/` puts them together.

One database and one output location serve one source folder. Otherwise, scanning a second folder would mark the first one's videos missing. The first scan saves the source path, and later commands with another one stop, unless `--relocate` says that the folder has moved. A random library ID names the queue, so several libraries can share one Redis. Every worker needs the source folder at the same path.

## Interfaces

The brief allows changing its interfaces:

- **`FileSystemInterface`** is asynchronous, because a synchronous call to a slow drive blocks the whole process. It lists one folder at a time, so the scanner controls memory use. `openFile` became `getFileInfo`, since it opens nothing. It adds `modifiedAt` and returns `null` when the file is gone.
- **`ThumbnailProcessInterface`** is unchanged. Behind it, `BestFrameProcess` runs `ffprobe` and several `ffmpeg` processes, so a timeout or a kill covers all of them.
- **`ThumbnailStorageInterface`** gained `location`, which is saved with each video, so `prune` knows where to look. `store` publishes a complete image or nothing.
- **The queue** is split into `JobProducerInterface` and `JobConsumerInterface`, because a scanner only adds jobs and a worker only takes them.

Storage and queue each have one test suite in `test/contract/` that every implementation passes. A new one needs a short spec file, and throws `UnavailableException` for outages to make workers wait.

Modules form layers, and each may only import from a layer above it in this list. ESLint checks this:

1. `file-system`, `queue`, `storage`
2. `database`, `resilience`
3. `prune`, `scanner`, `thumbnail`
4. `metrics`

## Scanning

1. List one folder at a time. Links are skipped, which avoids loops, and so is the output folder.
2. Read size and modified time for 16 files at a time, because on a network drive nearly all the time is spent waiting for answers. More would leave too few of Node's 64 file system threads if a drive freezes.
3. Record videos in batches of 500. New and changed ones become `pending`. Unchanged ones are only read: updating a timestamp wrote 66 MB per scan of 100,000 videos, and made the embedded database grow each time.
4. Queue every `pending` video. If more than 10,000 jobs are waiting, pause, which protects Redis memory.
5. After a complete scan, set `missingSince` on videos that were not seen.

An unreadable subfolder is logged and skipped, and nothing in it is marked missing. An unreadable source folder stops the scan.

`--watch` repeats the scan after a pause. Files changed in the last 10 seconds wait for a later scan, since they may still be copying. `--verify` also restores thumbnails that are missing from storage.

The job ID is a hash of path, size and modified time, so overlapping scans cannot queue the same version twice.

## Processing a video

1. Start an attempt in the database, before the first access to the file, so that a crash while reading it counts too.
2. Stop if the file is gone or has changed since it was queued. The next scan handles the new version.
3. Let ffmpeg write into a temporary folder. Success needs exit code 0 **and** an image that is not empty.
4. Check the file again, so that a thumbnail of an older version is not stored.
5. Store the image, then mark the video `done`.

A job can run twice, for example after a crash between storing and marking. That is safe, because it writes the same image to the same place.

The storage key mirrors the source folder and keeps the extension: `trips/a.mp4` becomes `trips/a.mp4.jpg`, which cannot collide with `trips/a.mov`.

### Choosing a frame

Videos often begin with a logo or a black screen, so every episode of a series would get the same thumbnail. `BestFrameProcess` takes one frame at each of 8 spots, from 10% to 80% of the length, and keeps the one with the best score. The end is left out because of credits and spoilers.

`score = visibility x detail² x (0.4 + 0.3 x contrast + 0.3 x colour)`

| Part       | Measured by ffmpeg as               | Effect                                      |
| ---------- | ----------------------------------- | ------------------------------------------- |
| Visibility | Average brightness                  | Dark and overexposed frames lose            |
| Detail     | Entropy of the brightness           | Plain colours, title cards and credits lose |
| Contrast   | Range between dark and bright areas | Flat, foggy frames score lower              |
| Colour     | Average saturation                  | Colourful frames score higher               |

The weights were tuned by eye on 108 frames of real episodes.

At each spot, the next key frame is used. Key frames are complete images, while every other frame only stores changes, so ffmpeg would have to decode everything since the last key frame. For a 4K video, that is 1.5 seconds of CPU time instead of 46. Short clips often have a single key frame. Once no key frame follows a spot, that spot and the later ones are decoded exactly.

The search ends after a quarter of the time limit and uses the best frame so far. If it finds nothing, for example because a file is cut off, ffmpeg picks a representative frame from the start.

## When things go wrong

| Problem                                      | Result                                                      |
| -------------------------------------------- | ----------------------------------------------------------- |
| Corrupt video, or no picture in it           | Fails at once, with the reason in `thumbs status`           |
| Any other error with one video               | Up to 3 attempts with growing pauses                        |
| ffmpeg takes longer than 2 minutes           | Killed, counts as a failed attempt                          |
| Storage, database or source folder is down   | Workers wait. No video fails, and no attempt is used up     |
| Disk full, or the temporary folder unusable  | The same, because the machine is the problem, not the video |
| A drive freezes                              | Calls get 30 seconds, then count as stuck                   |
| A worker crashes                             | Another worker takes over its videos                        |
| One video crashes its worker again and again | Given up after 3 crashes                                    |
| A worker is stopped                          | Finishes active videos for 30 seconds, hands back the rest  |

**Outages** (`OutageGuard`): an error is an outage when it would hit every video, such as a full disk, a lost connection or expired credentials. The operation is repeated in place, at most 30 seconds apart, so an S3 incident cannot turn the whole queue into failed videos. `run` gives up after a minute (`MAX_OUTAGE_SECONDS`), and the remaining videos stay `pending`. Workers and `--watch` keep waiting.

**Frozen drives** (`StuckOperationsTracker`): a process that is frozen inside the operating system survives even `SIGKILL`, usually on a disconnected network drive, and file system calls can freeze in the same way. Both are counted. Once the number reaches the concurrency limit, the worker starts no more jobs until some return, so work does not pile up on a dead drive.

**Crashes** (`CrashGuard`): each attempt raises a counter in the database, and recording any result resets it. Only a crash leaves it raised. A crash also raises it for healthy videos running beside the bad one, so the last try of a video runs alone. BullMQ has its own limit for crashes, which is set higher so that ours is reached first.

**Shutdown:** nothing can hold it up for long. After the 30 seconds, ffmpeg is killed, the attempt is recorded as `interrupted` and the job goes back to the queue without losing an attempt. ffmpeg runs in its own process group. Otherwise, Ctrl+C would reach it too, and the active videos would count as failed.

| Exit code | Meaning                                                                         |
| --------- | ------------------------------------------------------------------------------- |
| 0         | Success                                                                         |
| 1         | Finished, but some videos failed, paths were unreadable or thumbnails were kept |
| 2         | Could not run: wrong settings, unreadable source, unreachable service           |
| 130       | Interrupted. `worker` and `--watch` exit with 0 instead                         |
| 137       | Ended itself, because ffmpeg or a file system call was frozen                   |

## Pruning

1. Only complete scans mark videos missing, and a video that reappears is unmarked.
2. A thumbnail becomes removable after 7 days.
3. `thumbs prune` only lists what it would remove. `--apply` removes it.
4. If more than 10 videos and more than 10% of all are missing, nothing is removed without `--force`. An empty source folder always stops the command.
5. Each file is checked once more just before its thumbnail is removed.
6. A thumbnail in another storage than the current one is kept, and the command names that storage.

## The embedded database

PGlite allows one process at a time, so commands take a lock. It is a folder, because renaming one into place is atomic on every file system. A lock left by a crash is taken over if its process is gone from the same host. One from another host is never taken over, since its processes cannot be seen from here. Setting `DATABASE_URL` makes every command use Postgres instead.

## Running it

- Logs are JSON, or readable text in a terminal.
- A worker serves `/metrics` for Prometheus, `/health/live` and `/health/ready` on port 9464. A second worker on the same machine needs another `METRICS_PORT`, or `0` for any free one.
- S3 credentials need permission to put, get and delete objects and to list the bucket. Without the last one, S3 answers 403 for a missing object, which looks like an outage.
- systemd stops ffmpeg together with the worker by default. Set `KillMode=mixed`.

## Known limits

- The frame is chosen by light, contrast, colour and detail. Nothing recognises faces, or what a scene is about.
- A file replaced by one with the same size and modified time is not noticed. Reading every video on every scan would be the alternative.
- A renamed video is processed again, and its old thumbnail stays until `prune`.
- A deleted video that was never processed stays `pending` until `prune`.
- A video whose name is not valid UTF-8 is skipped with a warning.
- Changing the output location does not move existing thumbnails. `--verify` creates them again in the new one.
- An older thumbnail can replace a newer one if a worker freezes just before storing it, while another worker handles the new version.
- If a container is killed while using the embedded database, the next one asks you to delete the lock.
- If a smaller drive inside the source folder stays disconnected for more than 7 days without an error, `prune` lists its videos. Check a marker file on that drive first:

  ```sh
  test -e /videos/archive/.mounted && thumbs prune /videos --apply
  ```

## Next steps

- **Better frames:** a face detection or aesthetics model could replace `scoreFrame`.
- **Several sizes per video:** add the size to the job and the storage key, and let ffmpeg write all of them in one run.
- **An API or a web page:** `Video.repository.ts` already answers what exists and what failed.
- **Kubernetes:** the image, health checks and shutdown are ready. Scale workers on `thumbnails_waiting`.
