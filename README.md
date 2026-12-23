# thumbs

Scans a folder for videos and creates thumbnails of them in several sizes.

`thumbs run` does everything in one process and needs only Node and ffmpeg. For large libraries, `thumbs scan` puts the videos into a Redis queue, and as many `thumbs worker` processes as you like work through it, on one machine or several.

Finished videos are skipped, so you can stop at any time and run it again. With `--watch`, `run` and `scan` keep looking for new videos.

## Quick start

You need Node 24, pnpm and ffmpeg.

```sh
pnpm install
pnpm build
alias thumbs="node $PWD/dist/cli.js"

./scripts/generate-samples.sh samples
thumbs run samples
thumbs status
```

The images are in `thumbnails/`, for example `landscape.mp4.640.jpg`. The widths are 320, 640 and 1280 unless you choose others with `--widths 480,960`. Two of the samples fail on purpose: one file is corrupt, and one has only sound.

## How it works

```
           scan                                    worker x N
  ┌───────────────────────┐            ┌────────────────────────────────┐
  │ walk > filter > record│──> queue ──│ ffmpeg > check > store > record│
  └───────────┬───────────┘            └──────────┬──────────┬──────────┘
              │                                   │          │
              └────────────> database <───────────┘          └──> storage
```

`thumbs run` is both halves in one process. It keeps the queue in memory and uses an embedded Postgres ([PGlite](https://pglite.dev)), but the code that scans and creates thumbnails is the same.

[`docs/design.md`](docs/design.md) explains the decisions and what happens when something fails.

## Project structure

```
src/
  cli.ts            starts here
  program.ts        registers the commands
  config.ts         all settings

  commands/         one file per command
  setup/            creates the objects and connects them

  features/
    scan/           finds videos and queues them
    thumbnail/      creates the thumbnails of a video with ffmpeg
    prune/          cleans up after deleted videos

  infrastructure/
    database/       Postgres or PGlite
    queue/          Redis with BullMQ, or in memory
    storage/        S3 or local disk
    filesystem/     the source folder
    metrics/        Prometheus metrics and health checks

  shared/
    resilience/     outages, frozen drives and crashes
    exceptions/
    utils/
```

A folder may only import from the ones below it: `commands`, `setup`, `features`, `infrastructure`, `shared`. All of them may use `config.ts`. ESLint enforces this.

To follow a video through the code, read these files in order:

1. [`run.ts`](src/commands/run.ts) starts the scan and the queue.
2. [`ScanService.ts`](src/features/scan/ScanService.ts) finds new and changed videos and queues them.
3. [`ThumbnailService.ts`](src/features/thumbnail/ThumbnailService.ts) takes one video from the queue to the stored images.
4. [`ThumbnailGenerator.ts`](src/features/thumbnail/ThumbnailGenerator.ts) runs ffmpeg with a time limit and checks the result.
5. [`BestFrameProcess.ts`](src/features/thumbnail/BestFrameProcess.ts) compares 8 frames and keeps the best one.

Many calls are wrapped in `outages.run(...)`, which repeats them while a service is down.

## Commands

| Command                  | Purpose                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| `thumbs run [source]`    | Scan and create thumbnails in one process                          |
| `thumbs scan [source]`   | Queue videos for workers                                           |
| `thumbs worker [source]` | Create thumbnails for queued videos                                |
| `thumbs status`          | Show how many videos are done, and why others failed               |
| `thumbs retry-failed`    | Try failed videos again on the next scan                           |
| `thumbs prune [source]`  | List or remove thumbnails of videos that have been gone for 7 days |
| `thumbs migrate`         | Create or update the tables in Postgres                            |

`thumbs <command> --help` lists the options. Settings can also be environment variables or go into a `.env` file, see [`.env.example`](.env.example). `scan` and `worker` need `DATABASE_URL` and `REDIS_URL`, and `thumbs migrate` has to run once before them. Without `DATABASE_URL`, only one command can use the database at a time, so `status` does not work during `run`.

The exit code is 0 for success, 1 if the command finished but had problems, such as videos that failed, and 2 if it could not run or gave up. Ctrl+C gives 130, or 0 for `worker` and `--watch`.

## Demo with several workers

This starts Redis, Postgres, an S3 server, a scanner with `--watch` and three workers. The first build takes a few minutes.

```sh
docker compose up --build --detach --scale worker=3
docker compose exec scan thumbs status
docker compose down --volumes          # removes everything
```

The thumbnails are at <http://localhost:8888/buckets/thumbnails/>. Set `VIDEOS_DIR` to use your own videos instead of `samples/`.

## Tests

```sh
pnpm check                # lint, formatting, types and unit tests
pnpm test:contract        # Redis, Postgres and an S3 server, needs Docker
pnpm test:integration     # real ffmpeg, crashes and outages, needs Docker and ffmpeg
```

`pnpm dev run samples` runs from source, without a build.

## Where to change things

| Change                   | Where                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| Sizes, video extensions  | The settings `THUMBNAIL_WIDTHS` and `VIDEO_EXTENSIONS`, with defaults in `config.ts`              |
| Image format             | `imageFormat.ts`                                                                                  |
| Which frame is chosen    | `SPOTS` in `BestFrameProcess.ts` for where to look, `scoreFrame.ts` for what counts as good       |
| Which videos are skipped | `isVideo` and `readVideo` in `VideoScanner.ts`                                                    |
| Errors without a retry   | `PERMANENT_ERRORS` in `ffmpegErrors.ts`                                                           |
| Another storage          | Implement `ThumbnailStorageInterface`, then add it to `createStorage.ts` and `config.ts`          |
| Another queue            | Implement `JobProducerInterface` and `JobConsumerInterface`, then use them in `scan` and `worker` |
| A column in the database | `schema.ts`, then `pnpm db:generate`                                                              |

Finished videos keep their thumbnails after such a change, except that the next scan adds new widths. To create everything again, delete `thumbnails/` and run `thumbs run <folder> --verify`.
