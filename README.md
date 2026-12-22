# thumbs

Scans a folder for videos and generates a thumbnail for each one.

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

The images are in `thumbnails/`. Two of the samples fail on purpose: one is corrupt, and one has no picture.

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

1. [`Run.command.ts`](src/commands/Run.command.ts): the whole program on one page
2. [`Scan.service.ts`](src/modules/scanner/Scan.service.ts): finds new and changed videos and queues them
3. [`Thumbnail.service.ts`](src/modules/thumbnail/Thumbnail.service.ts): handles one video, from the job to the stored image
4. [`Thumbnail.generator.ts`](src/modules/thumbnail/Thumbnail.generator.ts): runs ffmpeg with a time limit and checks the result
5. [`BestFrame.process.ts`](src/modules/thumbnail/BestFrame.process.ts): compares 8 frames of a video and keeps the best
6. [`Database.schema.ts`](src/modules/database/Database.schema.ts): what is remembered about each video

Two things help on a first read. `outages.run(() => x())` means `x()`, repeated while a service is down. The classes are created and connected in `commands/utils/`.

```
src/
  commands/       one file per command, with their shared setup in utils/
  common/         settings, logging, exceptions, helpers
  modules/
    scanner/      find videos and queue them
    thumbnail/    make one thumbnail with ffmpeg
    queue/        in memory, or Redis with BullMQ
    storage/      local disk, or S3
    file-system/  read the source folder
    database/     tables and queries
    prune/        clean up after deleted videos
    metrics/      Prometheus metrics and health checks
    resilience/   outages, frozen drives and crashes
```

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
| Image size               | `SCALE` in `ffmpegParameters.ts`                                                                  |
| Image format             | `ImageFormat.constant.ts`                                                                         |
| Which frame is chosen    | `SPOTS` in `BestFrame.process.ts` for where to look, `scoreFrame.ts` for what counts as good      |
| Which videos are skipped | `isVideo` in `Video.scanner.ts` by name, `readVideo` by size or age                               |
| Video extensions         | The `VIDEO_EXTENSIONS` setting, or its default in `App.config.ts`                                 |
| Errors without a retry   | `PERMANENT_ERRORS` in `ffmpegErrors.ts`                                                           |
| Another storage          | Implement `ThumbnailStorageInterface`, then add it to `createStorage.ts` and `App.config.ts`      |
| Another queue            | Implement `JobProducerInterface` and `JobConsumerInterface`, then use them in `scan` and `worker` |
| A column in the database | `Database.schema.ts`, then `pnpm db:generate`                                                     |

Finished videos keep their thumbnail after such a change. To create all of them again, delete `thumbnails/` and run `thumbs run <folder> --verify`.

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
pnpm test:contract        # the shared storage and queue tests on real S3 and Redis, needs Docker
pnpm test:integration     # real ffmpeg, crashes and outages, needs Docker and ffmpeg
```

`pnpm dev run samples` runs from source, without a build.
