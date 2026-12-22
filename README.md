# thumbs

Scans a folder for videos and generates a thumbnail for each one.

It runs in two ways that share the same core code:

- **On one machine:** `thumbs run` needs only Node and ffmpeg.
- **On many machines:** `thumbs scan` queues videos in Redis, and any number of `thumbs worker` processes share the work.

Both can run once or keep watching for new videos. Runs are cheap to repeat, because finished videos are skipped, and safe to interrupt at any point.

## Quick start

You need Node 24, pnpm and ffmpeg, which includes ffprobe.

```sh
pnpm install
pnpm build
alias thumbs="node $PWD/dist/cli.js"

./scripts/generate-samples.sh samples
thumbs run samples
thumbs status
```

The samples include a corrupt file and one without a picture, so the result is:

```
Found 8 videos: 6 generated, 2 failed, 0 unchanged
```

```
6 done   0 pending   2 failed
  audio-only.mp4  does not contain any stream   1 attempt
  corrupt.mp4     moov atom not found           1 attempt
```

The images are in `thumbnails/`, in the same folder structure as the videos.

## Demo with several workers

This starts Redis, Postgres, an S3 server, a watching scanner and three workers. The first build downloads ffmpeg and takes a few minutes.

```sh
./scripts/generate-samples.sh samples
docker compose up --build --detach --scale worker=3
docker compose exec scan thumbs status
```

New videos are picked up once they are 10 seconds old, so everything is finished about 20 seconds after the start. The thumbnails are at <http://localhost:8888/buckets/thumbnails/>. Set `VIDEOS_DIR` to use your own videos.

Some things to try while it is busy:

```sh
docker compose stop postgres           # workers wait, and no video fails
docker compose start postgres
docker kill -s KILL thumbs-worker-2    # another worker finishes its videos within about a minute
docker compose logs --follow worker
docker compose down --volumes          # remove everything
```

## Commands

| Command                 | Purpose                                                       |
| ----------------------- | ------------------------------------------------------------- |
| `thumbs run [source]`   | Scan and generate in one process                              |
| `thumbs scan [source]`  | Queue videos for workers (needs Redis and Postgres)           |
| `thumbs worker`         | Generate thumbnails for queued videos (needs both, too)       |
| `thumbs status`         | Show counts, and why videos failed                            |
| `thumbs retry-failed`   | Try failed videos again on the next scan                      |
| `thumbs prune [source]` | List thumbnails of deleted videos, or remove with `--apply`   |
| `thumbs migrate`        | Create or update the tables in Postgres (`run` does it alone) |

Useful options for `run` and `scan`: `--watch` keeps scanning, `--verify` restores thumbnails missing from storage, and `--relocate` accepts that the source folder has moved. `thumbs <command> --help` lists all of them.

| Exit code | Meaning                                                                         |
| --------- | ------------------------------------------------------------------------------- |
| 0         | Success                                                                         |
| 1         | Finished, but some videos failed, paths were unreadable or thumbnails were kept |
| 2         | Could not run: wrong settings, unreadable source, unreachable service           |
| 130       | Interrupted. `worker` and `--watch` exit with 0 instead                         |
| 137       | Ended itself, because a file system call was frozen                             |

## Settings

Settings come from flags, environment variables or a `.env` file, in that order. [`.env.example`](.env.example) lists all of them. The main ones:

| Setting                     | Default              | Purpose                                                                       |
| --------------------------- | -------------------- | ----------------------------------------------------------------------------- |
| `SOURCE_DIR`                |                      | Folder with videos, at the same path on every worker                          |
| `STORAGE_DRIVER`            | `local`              | `local` or `s3`                                                               |
| `OUTPUT_DIR`                | `./thumbnails`       | Target of local storage                                                       |
| `S3_BUCKET`, `S3_ENDPOINT`… |                      | Target of S3 storage. Credentials and region come from the usual AWS settings |
| `DATABASE_URL`              | embedded database    | Postgres, required by `scan` and `worker`                                     |
| `REDIS_URL`                 |                      | Required by `scan` and `worker`                                               |
| `CONCURRENCY`               | half the CPU cores   | Videos processed at once, up to 32                                            |
| `TIMEOUT_SECONDS`           | 120                  | Time limit per video                                                          |
| `VIDEO_EXTENSIONS`          | 13 common extensions | For example `mp4,mov`                                                         |
| `SHUTDOWN_SECONDS`          | 30                   | Time active videos get to finish after `SIGTERM`                              |
| `METRICS_PORT`              | 9464                 | Worker only: `/metrics`, `/health/live`, `/health/ready`                      |

- Each source folder needs its own database and output location. Redis can be shared, because every library gets its own queue.
- A second worker on the same machine needs another `METRICS_PORT`, or `0` for any free one. The port opens after the first scan.
- S3 credentials need permission to put, get and delete objects and to list the bucket. Without the last one, S3 answers 403 for a missing object, which looks like an outage.

## How it works

```
           scan                                    worker x N
  ┌───────────────────────┐            ┌────────────────────────────────┐
  │ walk > filter > record│──> queue ──│ ffmpeg > check > store > record│
  └───────────┬───────────┘            └──────────┬──────────┬──────────┘
              │                                   │          │
              └────────────> database <───────────┘          └──> storage
```

The queue decides who works on what. The database records what is known about each video and what happened to it. Storage holds the images. `thumbs run` uses an in-memory queue and an embedded Postgres ([PGlite](https://pglite.dev)) for the same roles.

What happens when things go wrong:

| Problem                                      | Result                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| Corrupt video, or no picture in it           | Fails at once, with the reason in `thumbs status`                           |
| Any other error                              | Up to 3 attempts with growing pauses                                        |
| ffmpeg hangs                                 | Killed after the timeout, then retried                                      |
| Storage, database or source folder is down   | Workers wait. No video fails, and no attempt is used up                     |
| Disk full, or no usable temporary folder     | The same, because the problem is the machine and not the video              |
| A worker crashes                             | Another worker takes over its videos                                        |
| One video crashes its worker again and again | Given up after 3 crashes. Its last try runs alone, so others are not blamed |
| A worker is stopped                          | Finishes active videos, and hands back what it cannot finish in time        |

[`docs/design.md`](docs/design.md) has the details and the reasoning.

## Project structure

```
src/
  commands/       one file per command, which wires up its own dependencies
  common/         configuration, logging, exceptions, shared helpers
  modules/
    scanner/      finding videos, queueing them, watching
    thumbnail/    ffmpeg, timeouts, processing a job
    queue/        in-memory queue, BullMQ
    storage/      local disk, S3
    file-system/  access to the source folder
    catalog/      tables, videos, attempts, pruning
    database/     connections, migrations, the lock
    metrics/      Prometheus metrics, health checks
test/
  unit/  contract/  integration/  fakes/
```

## Changing and extending

| Change                 | Where                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Which frame is used    | `SPOTS` in `Thumbnail.process.ts` for where to look, `scoreFrame.ts` for what counts as a good frame    |
| Thumbnail size, format | `ffmpegParameters.ts`. For a format, also `createThumbnailKey.ts`                                       |
| Video extensions       | `VIDEO_EXTENSIONS`, or its default in `VideoExtensions.constant.ts`                                     |
| Permanent errors       | `FfmpegErrors.constant.ts`                                                                              |
| Another storage        | Implement `ThumbnailStorageInterface`, add it to `createStorage.ts` and its settings to `App.config.ts` |
| Another queue          | Implement `JobProducerInterface` and `JobConsumerInterface`, and use them in `scan` and `worker`        |
| Another file system    | Implement `FileSystemInterface`. ffmpeg still needs a path that it can open                             |

Storage and queue each have a shared test suite in `test/contract/`. A new implementation passes it by adding one short spec file, as `BullMq.queue.spec.ts` and `S3.storage.spec.ts` do. Throw `UnavailableException` for outages, and waiting for recovery works without further code.

## Development

```sh
pnpm dev run samples      # run from source, without a build
pnpm check                # lint, formatting, types and unit tests, in parallel
pnpm test                 # unit tests: no Docker, no ffmpeg
pnpm test:contract        # the real Redis and S3 implementations, needs Docker
pnpm test:integration     # real ffmpeg, processes, crashes and outages, needs both
pnpm db:generate          # create a migration after changing Catalog.schema.ts
```

The Docker tests start their own containers on random ports and remove them afterwards.

## Decisions

- **Rescanning instead of file system events.** Events are unreliable on network drives and lost while the process is down, so full scans would be needed anyway.
- **Redis next to Postgres.** BullMQ provides retries, backoff and crash recovery. It could also run on Postgres, but Redis is its default and most proven backend.
- **Postgres in both setups.** The embedded one means a single schema and one set of queries, and a reviewer needs no services.
- **No "processing" status in the database.** It would be wrong after every crash. Only the queue knows who is working.
- **The brief's file system interface became asynchronous**, because a synchronous call to a slow drive blocks the whole process.
- **Nothing is ever deleted automatically.** A disconnected drive looks like an empty folder. `prune` lists by default, waits 7 days, and stops when suspiciously many videos are missing.

## Known limits

- The best of 8 frames is chosen by light, contrast, colour and detail. Nothing recognises faces, or what a scene is about.
- A file replaced by one with the same size and modified time is not noticed.
- A renamed video is processed again, and its old thumbnail stays until `prune`.
- A deleted video that was never processed stays `pending` in `status` until `prune`.
- Changing the output location does not move existing thumbnails. `--verify` creates them again in the new one, and `prune` names the old one if something is left there to remove.
- A video whose name is not valid UTF-8 is skipped with a warning. Renaming it helps.
- A process frozen by the operating system cannot be killed. The worker starts no more work once too many are frozen.
- The embedded database allows one command at a time. Set `DATABASE_URL` to run several. If a container is killed while using it, the next one cannot tell whether the first still runs, and asks you to delete the lock.
- Service managers that signal every process at once, as systemd does by default, also stop ffmpeg. Set `KillMode=mixed`.
- The history of attempts is kept until its video is pruned.
- If a smaller drive inside the source folder stays disconnected for more than 7 days without an error, `prune` lists its videos. The preview is the last safeguard. For such setups, put a marker file on the drive and check it first:

  ```sh
  test -e /videos/archive/.mounted && thumbs prune /videos --apply
  ```

## Next steps

- **Better frames:** a face detection or aesthetics model could replace `scoreFrame`. It would need a much larger image and more CPU time.
- **Several sizes per video:** add the size to the job and the storage key, and let ffmpeg write all of them in one run.
- **An API or a web page:** `Video.repository.ts` already answers what exists and what failed. Thumbnails can be served from storage directly.
- **Kubernetes:** the image, health endpoints and `SIGTERM` handling are ready. Scale workers on `thumbnails_waiting`.
- **File system events:** use them to start a scan earlier, and keep the interval as a safety net.
