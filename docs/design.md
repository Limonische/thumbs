# Thumbnail generation service: design

Status: implemented, 2026-12-22

## 1. Intent

Scan a file system for video files and generate a thumbnail image for each one.

This is a take-home assignment for Insightful. The code will be reviewed live, and small changes may be requested on the spot. The brief asks for scalability, testability and a healthy project structure, and leaves the other design choices open.

Success means:

- One command produces real thumbnails on a laptop with no services running.
- The same core code runs as many workers behind a queue.
- Every design choice can be explained in a sentence or two, and common changes touch one file.

### Goals

- Process large trees without loading them into memory.
- Survive failing, hanging and crashing ffmpeg processes, and crashing workers.
- Make re-runs cheap and safe.
- Make storage and queue backends replaceable.
- Answer "what failed, and why?" after the fact.

### Non-goals

Public API, web UI, authentication, Kubernetes manifests, several thumbnail sizes per video, file system events. The README explains how each could be added.

### Anti-goals

- Abstractions with only one realistic implementation.
- A reviewer needing Docker just to see the program work.
- Any automatic deletion that a disconnected drive could trigger.

## 2. Approaches considered

| Approach                                         | Trade-off                                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| A. One-shot command with in-process concurrency  | Simplest to run, limited to one machine                                                 |
| **B. Scanner and workers over a queue (chosen)** | Scales across machines, needs Redis and Postgres                                        |
| C. Long-running watcher                          | Picks up new files by itself, needs care with half-copied files and disconnected drives |

B is the target architecture. A and C are also available, because they differ only in two independent settings: where jobs run (in-process or Redis) and when scans happen (once or repeatedly).

|                   | Once                            | Repeatedly                              |
| ----------------- | ------------------------------- | --------------------------------------- |
| In-process        | `thumbs run`                    | `thumbs run --watch`                    |
| Redis and workers | `thumbs scan` + `thumbs worker` | `thumbs scan --watch` + `thumbs worker` |

## 3. Architecture

```
           scan                                    worker x N
  ┌───────────────────────┐            ┌────────────────────────────────┐
  │ walk > filter > record│──> queue ──│ ffmpeg > check > store > record│
  └───────────┬───────────┘            └──────────┬──────────┬──────────┘
              │                                   │          │
              └────────────> database <───────────┘          └──> storage
```

- **The queue decides who works on what.** The database never holds a "processing" status, because it would be wrong after a crash.
- **The database records what is known about each video and what happened to it.**
- **Storage holds the images.**

One database and one output location serve one source folder. The first scan saves the source path in the database, once it has been able to read the folder, and every later command that uses a different one stops with exit code 2. Workers never choose the source folder: they wait for the first scan. The database also holds a random library ID, which names the queue, so several libraries can share one Redis. Otherwise, scanning a second folder would mark the first one's videos missing and overwrite thumbnails with equal paths. `--relocate` accepts a folder that has moved.

Every worker needs the source folder mounted at the same path, because ffmpeg takes a path.

### Commands

| Command                  | Purpose                                                                                           | Needs                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `thumbs run [source]`    | Scan and generate in one process                                                                  | Source, storage, ffmpeg                  |
| `thumbs scan [source]`   | Record videos and queue jobs                                                                      | Source, Redis, Postgres                  |
| `thumbs worker [source]` | Process queued jobs                                                                               | Source, storage, ffmpeg, Redis, Postgres |
| `thumbs status`          | Show counts and recent failures                                                                   | Database                                 |
| `thumbs retry-failed`    | Mark failed videos as pending and reset `unfinishedAttempts`, so the next scan or run queues them | Database                                 |
| `thumbs prune [source]`  | Preview or remove thumbnails of deleted videos                                                    | Source, storage, database                |
| `thumbs migrate`         | Apply database migrations                                                                         | Postgres                                 |

`run` applies migrations itself. In the distributed setup `migrate` runs once before the other services, so workers don't race each other.

All commands read the same settings from flags, environment variables or a `.env` file:

| Setting                       | Default                                   |
| ----------------------------- | ----------------------------------------- |
| `SOURCE_DIR`                  | None, required where the table says so    |
| `STORAGE_DRIVER`              | `local`, or `s3` with its bucket settings |
| `OUTPUT_DIR`                  | `./thumbnails`, for local storage         |
| `DATA_DIR`                    | `./.thumbs`, for the embedded database    |
| `DATABASE_URL`, `REDIS_URL`   | None, required by `scan` and `worker`     |
| `FFMPEG_PATH`, `FFPROBE_PATH` | `ffmpeg` and `ffprobe` on the `PATH`      |

`.env.example` lists the rest: concurrency, timeouts, scan interval, shutdown time and metrics port. Timeouts and intervals are limited to 24 days, because Node's timers fire at once when given more.

Commands check what they need at startup. A missing ffmpeg stops the command instead of failing every video, and a service that is unreachable or refuses the login is reported in one line. `status`, `retry-failed` and `prune` refuse to create a missing embedded database, since that would report zero videos when started from the wrong folder.

Exit codes: `0` success, `1` finished, but videos failed or paths were unreadable during this command, or `prune` had to keep something, `2` could not run (bad configuration, unreadable source folder, unreachable service), `130` interrupted. A command that ends with frozen operations kills itself, which shells report as `137`, because `process.exit()` would wait for them forever.

## 4. Interfaces

The brief allows changing its interfaces. Changes are listed with their reasons.

```ts
export default interface FileSystemInterface {
  listDirectory(path: string): AsyncIterable<DirectoryEntry>
  getFileInfo(path: string): Promise<FileInfo | null>
}
```

- Asynchronous, because a synchronous call to a remote file system blocks the whole process.
- Lists one directory at a time, so the scanner controls recursion and memory.
- `openFile` becomes `getFileInfo`, since it returns information and opens nothing. It gains `modifiedAt` and returns `null` when the file is gone.

```ts
export default interface ThumbnailProcessInterface {
  kill(): void
  waitForCompletion(): Promise<number>
  getStderr(): string
}

export type StartThumbnailProcess = (videoPath: string, outputPath: string) => ThumbnailProcessInterface
```

- Same shape as the brief. The ffmpeg version runs `ffprobe` and several `ffmpeg` processes behind this one interface, so a timeout or a kill covers all of them.

```ts
export default interface ThumbnailStorageInterface {
  readonly location: string
  store(key: string, filePath: string): Promise<void>
  exists(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}
```

- `location` names the place, such as a folder or `s3://bucket/prefix`. It is saved with each video, so `prune` knows where to look.
- `store` publishes a complete image or nothing. `delete` succeeds when the key is already gone.

```ts
export default interface JobProducerInterface {
  enqueue(jobs: ThumbnailJob[]): Promise<void>
  countWaiting(): Promise<number>
  close(): Promise<void>
}

export default interface JobConsumerInterface {
  start(processJob: ProcessJob): void
  stop(deadlineMs: number): Promise<void>
}
```

- Split in two, because the scanner only produces and the worker only consumes.
- `ProcessJob` receives the job, the attempt number with a flag for the last one, and an abort signal. The queue owns retries. The processor records a final failure in the database before reporting it to the queue, so a failure is never lost between the two.
- `enqueue` ignores a job that is already waiting or active.

| Interface                                      | Ships with        | Could add later           |
| ---------------------------------------------- | ----------------- | ------------------------- |
| `ThumbnailStorageInterface`                    | Local disk, S3    | GCS, Azure                |
| `JobProducerInterface`, `JobConsumerInterface` | In-memory, BullMQ | SQS, RabbitMQ             |
| `FileSystemInterface`                          | Node              | Other remote file systems |
| `StartThumbnailProcess`                        | ffmpeg            | Other generators          |

## 5. Data model

**`videos`**

| Column               | Notes                                                       |
| -------------------- | ----------------------------------------------------------- |
| `id`                 | Primary key                                                 |
| `path`               | Relative to the source folder, unique                       |
| `size`, `modifiedAt` | The version of the file, `modifiedAt` in whole milliseconds |
| `status`             | `pending`, `done` or `failed`                               |
| `thumbnailKey`       | Set when done                                               |
| `thumbnailLocation`  | The storage that holds the thumbnail, set when done         |
| `lastError`          | Set when failed                                             |
| `unfinishedAttempts` | Attempts in a row that started and never recorded a result  |
| `foundAt`            | When a scan found this version, or found the file again     |
| `missingSince`       | Set when a complete scan no longer finds it                 |

**`sources`**

| Column      | Notes                                             |
| ----------- | ------------------------------------------------- |
| `id`        | Always 1, so there is only one row                |
| `path`      | The source folder                                 |
| `libraryId` | Random, names the queue and survives `--relocate` |

**`attempts`**

| Column                    | Notes                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `id`, `videoId`           | Removed together with the video                                                                            |
| `size`, `modifiedAt`      | The version that was processed                                                                             |
| `startedAt`, `durationMs` |                                                                                                            |
| `result`                  | `succeeded`, `failed`, `timed-out`, `superseded`, `interrupted` by a shutdown, or empty if the worker died |
| `errorOutput`             | Last 4 KB of stderr, also after a timeout. The error message if there is none                              |

IDs are 64-bit, because an upsert uses up an ID even when it only updates a known video.

Postgres serves the distributed setup. `thumbs run` uses PGlite, which is Postgres embedded in the process, stored in `DATA_DIR`. Both use one schema and one set of migrations. PGlite allows one process at a time, so commands take a lock and fail with a clear message if another one is running. Setting `DATABASE_URL` makes every command use Postgres.

The lock is a folder, because renaming one into place is atomic on every file system, including exFAT, which has no hard links. It names its host and process. A lock left by a crash is taken over if that process is gone from the same host. A lock from another host is never taken over, since its processes cannot be seen from here: two containers sharing a folder even have the same process ID.

## 6. Behaviour

### Scanning

1. Walk the tree one directory at a time. Skip symlinks, which avoids loops, and skip the output folder.
2. Keep files with a known video extension, compared without case. The list is configurable. Skip names starting with `._`, which macOS writes next to files on some external drives. Size and modified time are read for 16 files at a time, also across folders, because on a network drive nearly all the time is spent waiting for answers. More would leave too few of Node's 64 file system threads if a drive freezes.
3. Record files in batches of 500:
   - new, or size or modified time changed: `pending`, with `lastError` and `unfinishedAttempts` reset
   - missing until now: clear `missingSince`
   - unchanged: write nothing
4. Queue every `pending` video in the batch. Videos marked `done` or `failed` are skipped.
5. If more than 10,000 jobs are waiting, pause until the backlog shrinks. This protects Redis memory.
6. After a complete walk, set `missingSince` on videos that were not seen. The scan remembers the IDs of those it saw, and skips videos that another scan has found since this one started.

Unchanged videos are only read, because most scans find nothing new. Updating a timestamp for each of 100,000 videos wrote 66 MB per scan, which is 95 GB a day at the default interval. The embedded database also grew with every scan, since PGlite has no autovacuum.

An unreadable subfolder is logged and skipped, and nothing beneath it is marked missing. The same goes for a video whose name is not valid UTF-8, which Linux allows: Node cannot pass such a name to ffmpeg, and Postgres cannot store it. A folder that takes longer than 30 seconds to answer counts as unreadable. Files with a modified time in the future are processed normally. An unreadable source folder stops the scan. A scan that crashes marks nothing missing.

`--verify` also checks that each `done` thumbnail still exists in storage, and marks it `pending` if not.

### Processing a job

1. Read `unfinishedAttempts`. If the row is gone or has another version, stop. If the number is already 3, mark the video `failed` and stop. If it is 2, wait until this video can run alone in the worker.
2. Add 1 to it and insert the `attempts` row, in one transaction. This comes before the first access to the file, so a crash while reading it counts too. Then read the file information. If the file is gone or its version differs from the job, record `superseded` and stop. The next scan handles the new version. If the source folder itself is empty or unreadable, treat it as an outage instead.
3. Run ffmpeg into a new local temporary folder.
4. Require exit code 0 **and** a non-empty image, so success never depends on the exit code alone.
5. Check the file version again, so a thumbnail of an older version is not stored.
6. Store the image, then mark the video `done`, only if the row still has the same version.
7. Always remove the temporary folder.

Recording any result, including a failure or an interruption, sets `unfinishedAttempts` back to 0. Only a worker that dies leaves it raised, so a video that keeps taking down its worker is given up after three tries, with or without Redis. A crash also raises the counter of healthy videos running beside the bad one. Running the last try alone clears them, because only the bad video can then crash the worker.

A job can run twice, for example after a crash between the two writes in step 6. That is safe, because it overwrites the same thumbnail with the same content.

### Duplicates

The job ID is `thumb-` plus a SHA-256 hash of path, size and modified time. Overlapping scans therefore cannot queue the same version twice. Finished and failed jobs are removed from Redis, because the database keeps the history and BullMQ would silently ignore a new job with a retained ID.

### Failures

| Failure                                           | Handling                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| ffmpeg reports a corrupt file or no video stream  | Fail immediately, no retry                                                           |
| Any other error for one video                     | Up to 3 attempts, exponential backoff from 5 seconds with jitter                     |
| Storage, database or source folder unavailable    | Wait and retry in place, without using up an attempt                                 |
| Longer than the timeout (default 2 minutes)       | Kill, wait up to 5 seconds, count as a failed attempt                                |
| Process still alive 5 seconds after the kill      | Release the slot and count the process as stuck until it exits                       |
| Reading the source takes longer than 30 seconds   | Fail the attempt and count the call as stuck until it returns                        |
| Writing to the output folder takes that long      | Count the call as stuck and treat it as an outage                                    |
| Temporary folder unusable, or ffmpeg cannot start | Wait and retry in place, because every video would fail                              |
| Worker crash                                      | BullMQ hands the job to another worker, up to the limit of three unfinished attempts |

Permanent errors are recognised by known stderr messages. Unknown messages are retried, since a needless retry costs less than a wrongly abandoned video. One failed video never stops a run.

ffmpeg runs in its own process group. Otherwise Ctrl+C in a terminal would reach it too, and the active videos would count as failed.

`kill` sends `SIGKILL`, since ffmpeg only writes to a temporary folder and has nothing to clean up. A process can survive it only while frozen inside the operating system, usually on a disconnected network drive. File system calls can freeze in the same way, so both are counted together. Once that number reaches the concurrency limit, the worker starts no more jobs and reports itself as not ready until some finish. This stops work piling up on a dead drive. A path with a stuck call is not touched again until that call returns, so a frozen folder counts once, however often it is scanned.

Frozen file system calls also occupy Node's thread pool, which has 4 threads by default and is shared with DNS lookups. The pool is therefore sized above the concurrency limit.

During an outage, waiting jobs hold their slots, so the worker pauses by itself and an S3 incident cannot turn the backlog into failed videos. Retries back off to at most 30 seconds apart, and the worker reports itself as not ready. Each retry checks the video file before starting ffmpeg, so ffmpeg never runs just to find out whether a drive is back. `run` gives up after one minute of outage or at the stuck limit (`MAX_OUTAGE_SECONDS`). It exits with code 2 and leaves the remaining videos `pending`. With `--watch` it keeps waiting.

If Redis is down, workers wait for it. A scan gives up after about 10 seconds: a single one exits with code 2, and a watching one tries again after its interval.

### Shutdown

On `SIGINT` or `SIGTERM`, a scan stops at the next file or folder. Workers stop taking jobs and let active ones finish for up to 30 seconds. After that, they kill ffmpeg, record the attempt as `interrupted` and hand the job back to the queue, where another worker can take it at once without losing an attempt. The video stays `pending`. An in-process run leaves it for the next run. If Redis is down at that moment, the job returns by itself once its lock expires. The deadline is ours because BullMQ's `close()` has no timeout.

Nothing can hold up a shutdown for much longer. A call to storage or the database that is still running after the 30 seconds gets one more second and is then abandoned, so that the interruption can still be recorded. All jobs together get 3 seconds for that, and closing each connection up to 3 more. Without this, an S3 server that accepts connections but never answers would delay the exit by more than a minute, and a container runtime would kill the worker first. Queries that get no answer within a minute count as an outage.

BullMQ counts each recovery after a crash as a stall and by default allows only one. The limit is raised to 10, so that our own limit on crashes is reached first. If BullMQ ever does give up, the video is still `pending`, so the next scan queues it again.

### Watching

`--watch` repeats the scan on an interval (default 60 seconds), counted from the end of the previous scan. Rescanning is used instead of file system events, which are unreliable on network mounts and lost while the process is down. Files modified in the last 10 seconds are left for a later scan, since they may still be copying. This delay is off by default without `--watch`.

If the source folder is unreadable on the first scan, the command exits with code 2, since that is probably a configuration mistake. On later scans it logs the problem and tries again after the interval.

### Storage

The key mirrors the source tree and keeps the original extension: `trips/a.mp4` becomes `trips/a.mp4.jpg`, which cannot collide with `trips/a.mov`.

- **Local:** copy to a temporary name in the destination folder, then rename.
- **S3:** a single upload, which S3 publishes only when complete.

An error is an outage when it would hit every video: a full or read-only disk, an unusable or frozen output folder, no connection, a 5xx, 429 or 403 response, a missing bucket, a wrong region or expired credentials. Anything else, such as a name that is too long, fails only the video concerned.

### Pruning

A disconnected network drive often looks like an empty folder, so "not found" is treated as a suspicion rather than a fact.

1. Only complete scans mark videos missing. A video that reappears is unmarked.
2. A thumbnail becomes removable after 7 days missing.
3. If more than 10 videos and more than 10% of the catalogue are missing, nothing is removed without `--force`. An empty or unreadable source folder always stops the command, which also protects small libraries.
4. `thumbs prune` only shows what it would remove. `--apply` removes it.
5. Each file and the source folder are checked once more just before removal, in case the drive disconnects halfway. The thumbnail is deleted first, then the row, so a crash can be repeated safely. The row is only deleted while it is still marked missing. If a scan has just found the file again, the video becomes `pending` instead.
6. A thumbnail in another storage than the current one is kept, together with its row, and the command names that storage. Otherwise, forgetting `--output` would delete the row and leave the image behind for good. A thumbnail that was moved by hand is found in the current storage and removed.

Known gap: a small nested drive that stays disconnected for more than 7 days without an error. The preview is the last safeguard. The README suggests a marker file for setups that need more.

### Choosing a frame

Videos often begin with a logo or a black screen, so the first seconds make poor thumbnails: every episode of a series would get the same one. Several frames are compared instead:

1. `ffprobe` reads the length of the video.
2. `ffmpeg` takes one frame at each of 8 spots, from 10% to 80% of the length, and measures and saves it in the same run. The end is left out because of credits and spoilers.
3. Each frame gets a score, and the best one becomes the thumbnail.

`score = visibility x detail² x (0.4 + 0.3 x contrast + 0.3 x colour)`

| Part       | Measured by ffmpeg as               | Effect                                                    |
| ---------- | ----------------------------------- | --------------------------------------------------------- |
| Visibility | Average brightness                  | Dark and overexposed frames lose, whatever else they show |
| Detail     | Entropy of the brightness           | Plain colours, title cards and credits lose               |
| Contrast   | Range between dark and bright areas | Flat, foggy frames score lower                            |
| Colour     | Average saturation                  | Colourful frames score higher                             |

Visibility never reaches zero, so a video that is dark throughout still gets its best frame. The weights were tuned by eye on 108 frames of real episodes.

At each spot, the next key frame is used. Key frames are complete images, while every other frame only stores changes, so ffmpeg would have to decode everything since the last key frame. For a 4K video with 10 seconds between key frames, this takes 1.5 seconds of CPU time instead of 46. Short clips often have a single key frame. Once no key frame follows a spot, that spot and the later ones are decoded exactly.

The spots are read one after another, so memory use stays that of a single ffmpeg. `-ss` before `-i` jumps to each spot without reading what comes before, so a long video takes no longer than a short one. The search ends early after a quarter of the time limit and uses the best frame so far, so heavy videos on slow machines do not time out because of it.

If no length or frame was found, ffmpeg runs once from the start. This happens when a file is cut off, states a wrong length or has a single frame. The `thumbnail` filter then picks a representative one of the first 100 frames. There, `-ss` must be left out completely, because even `-ss 0` seeks, which fails in a cut-off file. `-abort_on empty_output` is needed because ffmpeg 5 reports success when it wrote no image.

Images are scaled first so fewer pixels are held in memory. Arguments are passed as an array, never through a shell.

## 7. Observability

- **Logs:** structured JSON with the video path, job ID and attempt. Readable format in a terminal.
- **Metrics** (worker, Prometheus format at `/metrics`): jobs by result, duration histogram, active jobs, waiting jobs, stuck operations.
- **Health** (worker): `/health/live` for the process, `/health/ready` for Redis, the database, ongoing outages (including storage) and the stuck limit. It names the cause.
- **`thumbs status`:**

```
1,204 done   3 pending   2 failed
  a.mp4        moov atom not found   1 attempt
  trips/b.mkv  timed out             3 attempts
```

## 8. Stack

| Choice                                      | Reason                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| TypeScript 6.0, Node 24, ES modules         | Insightful uses TypeScript. Version 6.0 because `typescript-eslint` does not support 7 yet                               |
| pnpm                                        | Fast, strict about undeclared dependencies                                                                               |
| BullMQ, ioredis, Redis                      | Retries, backoff and crash recovery ready-made                                                                           |
| Drizzle, Postgres, PGlite                   | One schema for both database setups                                                                                      |
| AWS SDK v3                                  | S3 and compatible services                                                                                               |
| Commander, zod, pino, @prometheus-io/client | Commands, configuration checks, logs, metrics. The last one replaces `prom-client`, which is deprecated                  |
| Vitest, Testcontainers                      | Tests, including real Redis, Postgres and S3                                                                             |
| tsx, tsc                                    | Development and builds. Node's own TypeScript support rejects enums and parameter properties, which this code style uses |

No framework or dependency injection container. Classes receive dependencies through constructors, and each command wires up its own.

BullMQ 6 can also run on Postgres, which would remove Redis from the setup. Redis is used because it is BullMQ's default and most proven backend, and because it keeps queue traffic away from the database. Switching would be contained in the two BullMQ classes.

## 9. Code style

- **Formatting:** 120 columns, 2 spaces, no semicolons, single quotes, trailing commas, `x => x`.
- **Files:** one class, interface or enum per file, as the default export, named by role: `Video.scanner.ts`, `S3.storage.ts`, `ThumbnailStorage.interface.ts`, `VideoStatus.enum.constant.ts`. Types and utility functions use named exports. Utility files use camelCase.
- **Folders:** `src/modules/<feature>/` with `config`, `constants`, `interfaces`, `types` and `exceptions` inside when needed. Shared code goes in `src/common`.
- **Classes:** explicit `public` and `private` on every member except constructors, `private readonly` constructor parameters, contracts suffixed `Interface`.
- **Imports:** built-ins, then packages, then project files, separated by blank lines. Absolute project paths, no `../..`. `import type` for types.
- **Control flow:** early returns, one-line guards without braces, small private methods.
- **No comments.** Reasons belong in this document and the README. The only exception is code that a reader would otherwise "fix" and break.

### Tooling

| Tool                   | Setup                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `.editorconfig`        | UTF-8, LF, two spaces                                                                                                       |
| Prettier               | The formatting above, run separately from ESLint                                                                            |
| ESLint 10, flat config | `typescript-eslint` type-checked rules, member accessibility, import order, `consistent-type-imports`, no floating promises |
| TypeScript             | `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`                        |
| Import paths           | `#src/*` through `package.json` `imports`, which Node and TypeScript both resolve without a plugin                          |
| husky, lint-staged     | Lint and format staged files                                                                                                |
| commitlint             | Conventional commits                                                                                                        |
| GitHub Actions         | Lint and types, unit, contract and integration tests, and the Docker image as parallel jobs                                 |

## 10. Structure

```
src/
  cli.ts
  commands/        Run.command.ts, Scan.command.ts, Worker.command.ts, Status.command.ts,
                   RetryFailed.command.ts, Prune.command.ts, Migrate.command.ts
  common/          config, logger, exceptions, services, shared utils (may not import modules)
  modules/
    file-system/   Node.file-system.ts, Deadline.file-system.ts, Source.folder.ts
    scanner/       Video.scanner.ts, Scan.service.ts, Watch.service.ts
    thumbnail/     Thumbnail.processor.ts, Thumbnail.generator.ts, Thumbnail.process.ts, Ffmpeg.process.ts
    storage/       Local.storage.ts, S3.storage.ts, Deadline.storage.ts
    queue/         Memory.queue.ts, BullMq.producer.ts, BullMq.consumer.ts
    catalog/       Catalog.schema.ts, Video.repository.ts, Attempt.repository.ts, Prune.service.ts
    database/      connections, migrations, Database.lock.ts
    metrics/       Metrics.observer.ts, Metrics.server.ts
test/
  unit/  contract/  integration/  fakes/
docs/
  design.md
README.md
```

Modules form layers, and each may only import from a lower one, so none depend on each other in a circle. ESLint checks this:

1. `metrics`
2. `scanner`, `thumbnail`
3. `catalog`
4. `database`, `file-system`, `queue`, `storage`

## 11. Testing

- **Unit:** fakes for the file system and ffmpeg, PGlite for the database. No Docker, no ffmpeg, no real waiting: timeouts and backoff use fake timers.
- **Contract:** one suite per interface with several implementations. Local and S3 storage pass the same tests, and so do the in-memory and BullMQ queues, and the repositories on PGlite and Postgres.
- **Integration:** real ffmpeg on short videos generated by ffmpeg itself, and real Redis, Postgres and S3 through Testcontainers.
- **Crash recovery:** start two worker processes, kill one with `SIGKILL` mid-job, and check that the other finishes it. A second test kills the worker on every attempt and checks that the video is marked `failed` after three, while healthy videos running beside it finish.
- **Outage:** cut the connection to S3 during a run, restore it, and check that every video finishes and none is marked `failed`.

Unit, contract and integration tests are separate Vitest projects, so they can run in parallel and the fast ones can run alone.

## 12. Demo

`docker compose up --scale worker=3` starts Redis (append-only file on, `noeviction`), Postgres, SeaweedFS as the S3 server, `migrate`, `scan --watch` and three workers. A script generates sample videos, including a corrupt one. SeaweedFS is used because MinIO's repository is archived.

## 13. Known limits

Each of these is a deliberate trade-off.

- **A file replaced with one of the same size and modified time is not noticed.** Hashing contents would catch it, but means reading every video on every scan. Comparing `ctime` would too, but it also changes with permissions, so one `chmod -R` would regenerate the whole library.
- **Each scan walks the whole tree, so new videos wait for the next scan.** File system events would be faster, but missed events still require full scans, leaving two mechanisms instead of one.
- **A renamed video is processed again, and its old thumbnail waits for `prune`.** Matching new files to missing ones by size and time would add guesswork to save one ffmpeg run.
- **A process frozen by the operating system cannot be killed.** The stuck limit contains the damage until the drive recovers.
- **An older thumbnail can replace a newer one** if a worker freezes between the last version check and the upload while another worker handles the new version. Putting the version in the storage key would prevent it, at the cost of predictable names and extra cleanup.
