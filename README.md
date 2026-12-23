# thumbs

Scans a folder for videos and generates thumbnails for each one, in several sizes.

- **On one machine:** `thumbs run` needs only Node and ffmpeg.
- **On many machines:** `thumbs scan` queues videos in Redis, and any number of `thumbs worker` processes share the work.

Both skip videos that are already done, can be interrupted at any point, and keep watching for new videos with `--watch`.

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

The images are in `thumbnails/`, one per width: `landscape.mp4.320.jpg`, `landscape.mp4.640.jpg` and `landscape.mp4.1280.jpg`. Choose others with `--widths 480,960`. Two of the samples fail on purpose: one is corrupt, and one has no picture.

## How it works

```
           scan                                    worker x N
  ┌───────────────────────┐            ┌────────────────────────────────┐
  │ walk > filter > record│──> queue ──│ ffmpeg > check > store > record│
  └───────────┬───────────┘            └──────────┬──────────┬──────────┘
              │                                   │          │
              └────────────> database <───────────┘          └──> storage
```

`thumbs run` does both halves in one process, with an in-memory queue and an embedded Postgres ([PGlite](https://pglite.dev)). The scanner and the thumbnail code are the same in both setups.

## Where to start reading

These six files cover the main path:

1. [`run.ts`](src/commands/run.ts): the whole program on one page
2. [`ScanService.ts`](src/features/scan/ScanService.ts): finds new and changed videos and queues them
3. [`ThumbnailService.ts`](src/features/thumbnail/ThumbnailService.ts): handles one video, from the job to the stored image
4. [`ThumbnailGenerator.ts`](src/features/thumbnail/ThumbnailGenerator.ts): runs ffmpeg with a time limit and checks the result
5. [`BestFrameProcess.ts`](src/features/thumbnail/BestFrameProcess.ts): compares 8 frames of a video and keeps the best
6. [`schema.ts`](src/infrastructure/database/schema.ts): what is remembered about each video

`outages.run(() => x())` means `x()`, repeated while a service is down.

```
src/
  cli.ts            starts here
  program.ts        registers the commands
  config.ts         all settings

  commands/         what you can type, one file each
  setup/            creates the objects and connects them

  features/         what the app does
    scan/           find videos and queue them
    thumbnail/      make the thumbnails of a video with ffmpeg
    prune/          clean up after deleted videos

  infrastructure/   what the app talks to
    database/       tables and queries
    queue/          in memory, or Redis with BullMQ
    storage/        local disk, or S3
    filesystem/     the source folder
    metrics/        Prometheus metrics and health checks

  shared/           used everywhere
    resilience/     outages, frozen drives and crashes
    exceptions/
    utils/
```

- **Imports:** `commands`, `setup`, `features`, `infrastructure` and `shared` only import from the ones after them in this list, and all of them may use `config.ts`. ESLint checks this.
- **File names:** a file is named after what it exports, `S3Storage.ts` for a class and `createStorage.ts` for a function. Commands are named as you type them, and files with several exports after their topic, like `config.ts`.

[`docs/design.md`](docs/design.md) explains the decisions and what happens when things go wrong.

## Commands

| Command                 | Purpose                                                     |
| ----------------------- | ----------------------------------------------------------- |
| `thumbs run [source]`   | Scan and generate in one process                            |
| `thumbs scan [source]`  | Queue videos for workers                                    |
| `thumbs worker`         | Generate thumbnails for queued videos                       |
| `thumbs status`         | Show counts, and why videos failed                          |
| `thumbs retry-failed`   | Try failed videos again on the next scan                    |
| `thumbs prune [source]` | List thumbnails of deleted videos, or remove with `--apply` |
| `thumbs migrate`        | Create or update the tables in Postgres                     |

`thumbs <command> --help` lists the options. Settings can also come from environment variables or a `.env` file, and [`.env.example`](.env.example) lists them all. `scan` and `worker` need `DATABASE_URL` and `REDIS_URL`.

## Common changes

| Change                   | Where                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| Image sizes              | The `THUMBNAIL_WIDTHS` setting, or its default in `config.ts`                                     |
| Image format             | `imageFormat.ts`                                                                                  |
| Which frame is chosen    | `SPOTS` in `BestFrameProcess.ts` for where to look, `scoreFrame.ts` for what counts as good       |
| Which videos are skipped | `VideoScanner.ts`: `isVideo` knows the name, `readVideo` also the size and date                   |
| Video extensions         | The `VIDEO_EXTENSIONS` setting, or its default in `config.ts`                                     |
| Errors without a retry   | `PERMANENT_ERRORS` in `ffmpegErrors.ts`                                                           |
| Another storage          | Implement `ThumbnailStorageInterface`, then add it to `createStorage.ts` and `config.ts`          |
| Another queue            | Implement `JobProducerInterface` and `JobConsumerInterface`, then use them in `scan` and `worker` |
| A column in the database | `schema.ts`, then `pnpm db:generate`                                                              |

The next scan adds a new width to finished videos. After any other change, they keep their thumbnails. To create all of them again, delete `thumbnails/` and run `thumbs run <folder> --verify`.

## Demo with several workers

This starts Redis, Postgres, an S3 server, a watching scanner and three workers. The first build takes a few minutes.

```sh
docker compose up --build --detach --scale worker=3
docker compose exec scan thumbs status
docker compose down --volumes          # remove everything
```

The thumbnails are at <http://localhost:8888/buckets/thumbnails/>. Set `VIDEOS_DIR` to use your own videos instead of `samples/`.

## Tests

```sh
pnpm check                # lint, formatting, types and unit tests
pnpm test:contract        # the shared tests on real S3, Redis and Postgres, needs Docker
pnpm test:integration     # real ffmpeg, crashes and outages, needs Docker and ffmpeg
```

`pnpm dev run samples` runs from source, without a build.
