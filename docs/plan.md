# Thumbnail Generation Service Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A command line program that scans a folder for videos and generates a thumbnail for each, in one process or across many workers.

**Architecture:** A scanner records videos in a database and queues jobs. A processor turns each job into a stored thumbnail. Queue, storage, file system and ffmpeg sit behind interfaces, so `thumbs run` (in-memory queue, PGlite, local disk) and `thumbs scan` + `thumbs worker` (BullMQ, Postgres, S3) share the same core.

**Tech Stack:** TypeScript 6.0, Node 24, pnpm 11, BullMQ 6, Drizzle, Postgres, PGlite, AWS SDK v3, Commander, zod, pino, prom-client, Vitest, Testcontainers.

**Spec:** [design.md](design.md)

## Global Constraints

- TypeScript `~6.0.3`, because `typescript-eslint` 8 requires `<6.1`. Node `>=24`. ES modules only.
- No comments in code, except where a reader would otherwise "fix" something and break it.
- Style follows section 9 of the spec: 120 columns, no semicolons, single quotes, explicit `public`/`private`, one default export per file named by role (`Video.scanner.ts`), types and utilities as named exports, early returns, blank line between import groups.
- Imports use `#src/*` and `#test/*`, never `../..`.
- Modified times are whole milliseconds since the epoch, as `number`, everywhere outside the file system adapter.
- Video paths are relative to the source folder and use `/`.
- Unit tests need no Docker, no ffmpeg and no real waiting. Fake timers are used only in tests that don't touch PGlite.
- Every task ends with `pnpm check` (lint, format check, type check, unit tests) passing, then one conventional commit. Nothing is pushed.

## Review Focus

Situations the spec implies but does not spell out. Each has a test in the task named.

1. A video being overwritten during `--watch` is too fresh to process. It must not be marked missing (Task 4).
2. An unreadable folder `trips` protects what is beneath it, but not `trips-2`, and `%` or `_` in a folder name is taken literally (Task 3).
3. Videos larger than 2 GB are recorded without overflow (Task 3).
4. A 255-byte file name leaves no room for `.jpg`. Only that video fails, and it is not treated as a storage outage (Task 7).
5. The drive disconnects while ffmpeg is running. The video waits for the drive instead of being marked `failed` (Task 6).

## File Map

```
src/
  cli.ts                         sets the thread pool size, then imports program.ts
  program.ts                     Commander setup
  commands/                      one file per command, each wires its own dependencies
  common/
    config/App.config.ts
    exceptions/                  Permanent, Unavailable, Outage, Interrupted, Configuration
    logger/createLogger.ts
    services/                    Exclusive.lock.ts, StuckOperations.tracker.ts, Outage.guard.ts
    utils/                       createJobId.ts, isSameVersion.ts, runCommand.ts, createShutdownSignal.ts
  modules/
    file-system/                 Node.file-system.ts, Deadline.file-system.ts, Source.folder.ts
    scanner/                     Video.scanner.ts, Scan.service.ts, Watch.service.ts
    thumbnail/                   Thumbnail.generator.ts, Thumbnail.processor.ts, Ffmpeg.process.ts
    storage/                     Local.storage.ts, S3.storage.ts, createStorage.ts
    queue/                       Memory.queue.ts, BullMq.producer.ts, BullMq.consumer.ts
    catalog/                     Video.repository.ts, Attempt.repository.ts, Source.repository.ts, Prune.service.ts
    database/                    Database.schema.ts, createDatabase.ts, Database.lock.ts, migrations/
    metrics/                     Metrics.observer.ts, Metrics.server.ts
test/
  fakes/  unit/  contract/  integration/
```

Repositories are plain classes without interfaces. They have one implementation, and unit tests run them on PGlite.

---

### Task 1: Project setup

**Files:** Create `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `eslint.config.js`, `prettier.config.js`, `.editorconfig`, `.gitignore`, `.nvmrc`, `commitlint.config.js`, `.husky/pre-commit`, `.husky/commit-msg`, `src/common/utils/createJobId.ts`, `src/modules/queue/types/ThumbnailJob.type.ts`, `test/unit/createJobId.spec.ts`

**Produces:**

```ts
export type ThumbnailJob = { videoId: number; path: string; size: number; modifiedAt: number }
export const createJobId: (job: ThumbnailJob) => string
```

Scripts: `dev`, `build`, `lint`, `format`, `format:check`, `typecheck`, `test` (unit), `test:contract`, `test:integration`, `check`.

- [ ] **Step 1:** Run `git init`. Copy `.editorconfig` and the Prettier options from the reference project. Write the remaining configuration as in section 9 of the spec.
  - `package.json` `imports`: `"#src/*": { "development": "./src/*.ts", "default": "./dist/*.js" }` and `"#test/*": "./test/*.ts"`. `tsconfig.json` sets `customConditions: ["development"]`, and Vitest and tsx use the same condition.
  - ESLint: `strictTypeChecked`, `explicit-member-accessibility` with `constructors: 'no-public'`, `consistent-type-imports`, `import-x/order` with blank lines between groups, `eslint-config-prettier` last.
  - Vitest: projects `unit`, `contract`, `integration`.
- [ ] **Step 2:** Write the failing tests for `createJobId`:

```ts
expect(createJobId(job)).toMatch(/^thumb-[0-9a-f]{64}$/)
expect(createJobId({ ...job, videoId: 99 })).toBe(createJobId(job))
expect(createJobId({ ...job, size: 2 })).not.toBe(createJobId(job))
expect(createJobId({ ...job, modifiedAt: 2 })).not.toBe(createJobId(job))
expect(createJobId({ ...job, path: 'a', size: 11 })).not.toBe(createJobId({ ...job, path: 'a1', size: 1 }))
```

- [ ] **Step 3:** Run `pnpm test`. Expected: FAIL, module not found.
- [ ] **Step 4:** Implement as SHA-256 over `JSON.stringify([path, size, modifiedAt])`.
- [ ] **Step 5:** Run `pnpm check && pnpm build`. Expected: PASS, and `node -e "import('#src/common/utils/createJobId')"` resolves from `dist`.
- [ ] **Step 6:** Commit the docs as `docs: add design and implementation plan`, then the setup as `build: set up project tooling`.

---

### Task 2: Video scanner

**Files:** Create `src/modules/file-system/interfaces/FileSystem.interface.ts`, `types/DirectoryEntry.type.ts`, `types/FileInfo.type.ts`, `src/modules/scanner/Video.scanner.ts`, `types/ScannedVideo.type.ts`, `constants/VideoExtensions.constant.ts`, `exceptions/SourceUnreadable.exception.ts`, `test/fakes/Memory.file-system.ts`, `test/unit/Video.scanner.spec.ts`

**Produces:**

```ts
export default interface FileSystemInterface {
  listDirectory(path: string): AsyncIterable<DirectoryEntry>
  getFileInfo(path: string): Promise<FileInfo | null>
}
export type DirectoryEntry = { name: string; path: string; kind: 'file' | 'directory' | 'other' }
export type FileInfo = { path: string; size: number; modifiedAt: number; isDirectory: boolean }
export type VideoFile = { path: string; size: number; modifiedAt: number }
export type ScannedVideo = VideoFile & { isSettling: boolean }

class VideoScanner {
  constructor(fileSystem: FileSystemInterface, options: { extensions: string[]; excludedPaths: string[]; settleMs: number })
  public walk(sourceDir: string, onUnreadable: (path: string, error: unknown) => void): AsyncGenerator<ScannedVideo>
}

class MemoryFileSystem implements FileSystemInterface {
  public addFile(path: string, info?: Partial<FileInfo>): void
  public removeFile(path: string): void
  public addSymlink(path: string): void
  public failOn(path: string, error: Error): void
  public disconnect(): void
  public reconnect(): void
}
```

`disconnect` makes the source folder look empty, as an unmounted drive does.

- [ ] **Step 1:** Write the failing tests:
  - finds `a.mp4`, `B.MOV` and `trips/c.mkv`, and ignores `notes.txt` and `mp4`
  - yields paths relative to the source
  - does not enter symlinks or excluded folders
  - calls `onUnreadable('trips', error)` when `trips` fails to list, and still yields videos from its siblings
  - calls `onUnreadable('a.mp4', error)` when reading its information fails
  - throws `SourceUnreadableException` when the source folder itself fails to list
  - with `settleMs: 10_000`, a file modified 5 seconds ago has `isSettling: true`, and one modified 11 seconds ago has `false`
  - lists `b/` only after everything in `a/` was consumed, which proves it streams
- [ ] **Step 2:** Run `pnpm test Video.scanner`. Expected: FAIL.
- [ ] **Step 3:** Implement with an explicit stack of folders, not recursion. Extensions: `mp4 mov mkv avi webm m4v mpg mpeg wmv flv ts m2ts 3gp`.
- [ ] **Step 4:** Run `pnpm check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(scanner): find videos in a file system`.

---

### Task 3: Database and catalogue

**Files:** Create `src/modules/database/Database.schema.ts`, `createDatabase.ts`, `drizzle.config.ts`, `migrations/`, `src/modules/catalog/Video.repository.ts`, `Attempt.repository.ts`, `Source.repository.ts`, `constants/VideoStatus.enum.constant.ts`, `constants/AttemptResult.enum.constant.ts`, `test/fakes/createTestDatabase.ts`, and one spec per repository

**Consumes:** `VideoFile`, `ThumbnailJob`

**Produces:**

```ts
enum VideoStatus { PENDING = 'pending', DONE = 'done', FAILED = 'failed' }
enum AttemptResult {
  SUCCEEDED = 'succeeded', FAILED = 'failed', TIMED_OUT = 'timed-out',
  SUPERSEDED = 'superseded', INTERRUPTED = 'interrupted',
}

export type DatabaseConnection = {
  database: Database
  migrate(): Promise<void>
  ping(): Promise<void>
  close(): Promise<void>
}
export const createDatabase: (options: { databaseUrl?: string; dataDir?: string }) => Promise<DatabaseConnection>

class VideoRepository {
  public currentTime(): Promise<Date>
  public record(files: VideoFile[]): Promise<VideoRecord[]>
  public touch(paths: string[]): Promise<void>
  public markMissing(options: { seenBefore: Date; unreadablePaths: string[] }): Promise<number>
  public markPending(ids: number[]): Promise<void>
  public getUnfinishedAttempts(job: ThumbnailJob): Promise<number | null>
  public fail(job: ThumbnailJob, error: string): Promise<void>
}

class AttemptRepository {
  public start(job: ThumbnailJob): Promise<StartedAttempt | null>
  public finish(attempt: StartedAttempt, outcome: AttemptOutcome): Promise<void>
  public recordSuperseded(job: ThumbnailJob): Promise<void>
}
export type StartedAttempt = { id: number; job: ThumbnailJob; startedAt: Date }
export type AttemptOutcome = {
  result: AttemptResult
  errorOutput?: string
  video?: { status: VideoStatus.DONE; thumbnailKey: string } | { status: VideoStatus.FAILED; error: string }
}

class SourceRepository {
  public bind(sourceDir: string, options: { relocate: boolean }): Promise<void>
}
```

- `VideoRecord` is a row of `videos`. `Database` is the Drizzle type shared by both drivers.
- `size` and `modifiedAt` are `bigint` columns in number mode. `attempts` stores both too, to show which version was processed.
- Every write for a job matches on `id`, `size` and `modifiedAt`, so an outdated job changes nothing. `getUnfinishedAttempts` and `start` return `null` in that case.
- Times come from the database clock, so workers with different clocks agree.
- `start` increments the counter and inserts the row in one transaction. `finish` updates the attempt, resets the counter and applies `video` in one transaction.

- [ ] **Step 1:** Write the failing tests on an in-memory PGlite:
  - `record` returns new files as `pending`; recording a `done` file again keeps `done` and clears `missingSince`
  - a changed size, a newer time and an **older** time each reset the video to `pending`, with no error and `unfinishedAttempts` 0
  - a file of `5_000_000_000` bytes is stored exactly
  - `markMissing` marks unseen videos and returns the count; a second call keeps the original `missingSince`
  - with `unreadablePaths: ['trips']`, `trips/a.mp4` is protected and `trips-2/a.mp4` is marked; with `['100%_done']`, `100%_done/a.mp4` is protected and `100x-done/a.mp4` is marked
  - `touch` updates `lastSeenAt` without changing status or version
  - `start` twice gives a counter of 2; `finish` with any result gives 0
  - `finish` for an outdated version leaves the video `pending`
  - `bind` accepts the same folder again, throws `SourceMismatchException` for another, and accepts it with `relocate: true`
- [ ] **Step 2:** Run `pnpm test Video.repository Attempt.repository Source.repository`. Expected: FAIL.
- [ ] **Step 3:** Write the schema, generate the migration with `drizzle-kit generate`, and implement the repositories. Use `starts_with` rather than `LIKE` for folder matching. Make the build copy `migrations/` to `dist`.
- [ ] **Step 4:** Run `pnpm check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(catalog): store videos and attempts`.

---

### Task 4: Scan service

**Files:** Create `src/modules/queue/interfaces/JobProducer.interface.ts`, `src/modules/storage/interfaces/ThumbnailStorage.interface.ts`, `src/modules/scanner/Scan.service.ts`, `types/ScanSummary.type.ts`, `src/common/utils/createThumbnailKey.ts`, `test/fakes/Recording.producer.ts`, `test/fakes/Memory.storage.ts`, `test/unit/Scan.service.spec.ts`

**Consumes:** `VideoScanner`, `VideoRepository`

**Produces:**

```ts
export default interface JobProducerInterface {
  enqueue(jobs: ThumbnailJob[]): Promise<void>
  countWaiting(): Promise<number>
  close(): Promise<void>
}
export default interface ThumbnailStorageInterface {
  store(key: string, filePath: string): Promise<void>
  exists(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}
export type ScanSummary = { found: number; queued: number; missing: number; unreadablePaths: string[] }
export const createThumbnailKey: (videoPath: string) => string

class ScanService {
  constructor(dependencies: { scanner; videos; producer; storage; logger }, options: { batchSize: 500; maxWaiting: 10_000; pollMs: 1_000 })
  public scan(options: { sourceDir: string; verify: boolean; signal: AbortSignal }): Promise<ScanSummary>
}
```

- [ ] **Step 1:** Write the failing tests:
  - queues new videos, and queues nothing on a second scan once they are `done`
  - does not queue `failed` videos, and queues them again after the file changes
  - queues `pending` videos again on every scan
  - 1,201 videos give three `enqueue` calls of 500, 500 and 201
  - at 10,001 waiting jobs it queues nothing until the count drops, and an abort during that wait ends the scan promptly
  - an aborted or crashed scan marks nothing missing
  - a settling video that is already known is neither queued nor marked missing
  - `verify` queues a `done` video whose thumbnail is gone from storage, and leaves the others
  - `createThumbnailKey('trips/a.mp4')` is `trips/a.mp4.jpg`
- [ ] **Step 2:** Run `pnpm test Scan.service`. Expected: FAIL.
- [ ] **Step 3:** Implement. Take `currentTime()` before walking and pass it to `markMissing` only after a complete walk. Settling videos go to `touch`.
- [ ] **Step 4:** Run `pnpm check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(scanner): record and queue videos`.

---

### Task 5: In-memory queue

**Files:** Create `src/modules/queue/interfaces/JobConsumer.interface.ts`, `types/ProcessJob.type.ts`, `src/modules/queue/Memory.queue.ts`, `src/common/exceptions/Permanent.exception.ts`, `Interrupted.exception.ts`, `test/contract/describeQueue.ts`, `test/unit/Memory.queue.spec.ts`

**Produces:**

```ts
export type AttemptContext = { attempt: number; isLastAttempt: boolean; signal: AbortSignal }
export type ProcessJob = (job: ThumbnailJob, context: AttemptContext) => Promise<void>

export default interface JobConsumerInterface {
  start(processJob: ProcessJob): void
  stop(deadlineMs: number): Promise<void>
}
export type QueueOptions = { concurrency: number; maxAttempts: number; backoffMs: number }

class MemoryQueue implements JobProducerInterface, JobConsumerInterface {
  constructor(options: QueueOptions)
  public waitUntilIdle(): Promise<void>
}
export type QueueUnderTest = { producer: JobProducerInterface; consumer: JobConsumerInterface; close(): Promise<void> }
export const describeQueue: (name: string, createQueue: (options: QueueOptions) => Promise<QueueUnderTest>) => void
```

Defaults: 3 attempts, 5,000 ms. The delay before attempt `n + 1` is `backoffMs * 2 ** (n - 1)`, reduced by up to half at random.

- [ ] **Step 1:** Write the shared suite in `describeQueue`:
  - processes every job once and never exceeds `concurrency`
  - the same job queued twice while waiting or active runs once
  - a job can be queued again after it succeeded, and after it failed
  - an ordinary error is retried with `attempt` 1, 2, 3, and `isLastAttempt` is true only for 3
  - `PermanentException` is not retried
  - `stop(1_000)` lets an active job finish and starts no new one
  - `stop(0)` aborts `signal`, and a job that then throws `InterruptedException` is not retried or reported as failed
  - `countWaiting` includes jobs waiting for a retry
- [ ] **Step 2:** Add tests for `MemoryQueue` alone: `waitUntilIdle` resolves only after retries finish, and resolves immediately when empty.
- [ ] **Step 3:** Run `pnpm test Memory.queue`. Expected: FAIL.
- [ ] **Step 4:** Implement, then run `pnpm check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(queue): add in-memory queue`.

---

### Task 6: Thumbnail generator and processor

**Files:** Create `src/modules/thumbnail/interfaces/ThumbnailProcess.interface.ts`, `interfaces/ProcessingObserver.interface.ts`, `Thumbnail.generator.ts`, `Thumbnail.processor.ts`, `utils/isPermanentError.ts`, `exceptions/GenerationFailed.exception.ts`, `exceptions/GenerationTimeout.exception.ts`, `src/modules/file-system/Source.folder.ts`, `src/common/services/Exclusive.lock.ts`, `StuckOperations.tracker.ts`, `Outage.guard.ts`, `src/common/exceptions/Unavailable.exception.ts`, `Outage.exception.ts`, `test/fakes/Fake.thumbnail-process.ts`, and one spec per class

**Consumes:** everything from Tasks 2 to 5

**Produces:**

```ts
export type StartThumbnailProcess = (videoPath: string, outputPath: string) => ThumbnailProcessInterface

class StuckOperationsTracker {
  constructor(limit: number)
  public track(operation: Promise<unknown>): void
  public get count(): number
  public get isLimitReached(): boolean
  public waitUntilAvailable(signal: AbortSignal): Promise<void>
}
class ExclusiveLock {
  public runShared<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T>
  public runExclusive<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T>
}
class OutageGuard {
  constructor(options: { maxWaitMs: number; initialDelayMs: 1_000; maxDelayMs: 30_000 })
  public run<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T>
  public get isAvailable(): boolean
}
class SourceFolder {
  constructor(fileSystem: FileSystemInterface, sourceDir: string)
  public assertAvailable(): Promise<void>
}
class ThumbnailGenerator {
  constructor(startProcess: StartThumbnailProcess, stuck: StuckOperationsTracker, options: { timeoutMs: 120_000; killGraceMs: 5_000 })
  public generate(videoPath: string, signal: AbortSignal): Promise<{ filePath: string; dispose(): Promise<void> }>
}
class ThumbnailProcessor {
  constructor(dependencies: ThumbnailProcessorDependencies, options: { sourceDir: string; maxUnfinishedAttempts: 3 })
  public process: ProcessJob
}
export default interface ProcessingObserverInterface {
  jobStarted(): void
  jobFinished(result: AttemptResult, details: { durationMs: number; isFinal: boolean }): void
}
```

- `OutageGuard` retries only `UnavailableException`. After `maxWaitMs` it throws `OutageException`. Workers use `Infinity`, and `run` uses 60,000.
- `assertAvailable` throws `UnavailableException` when the source folder is empty or cannot be listed.
- A failed ffmpeg run is followed by `assertAvailable`, inside the outage guard, so a disconnected drive repeats the generation instead of using up an attempt.
- Permanent messages: `Invalid data found when processing input`, `moov atom not found`, `does not contain any stream`.

- [ ] **Step 1:** Write the failing generator tests, with fake timers:
  - exit code 0 and a non-empty file returns the path, and `dispose` removes the folder
  - exit code 0 with a missing or empty file throws `GenerationFailedException`
  - a non-zero exit code throws with the last 4 KB of stderr, as `PermanentException` for each permanent message
  - after 120 seconds the process is killed and `GenerationTimeoutException` is thrown
  - a process that ignores `kill` releases the caller after 5 more seconds, gives `stuck.count` 1, and 0 once it exits
  - an abort kills the process and throws `InterruptedException`
  - the temporary folder is removed in every failing case
- [ ] **Step 2:** Write the failing tests for the three services:
  - `ExclusiveLock`: shared tasks overlap; an exclusive task waits for them and blocks later ones; an abort while waiting rejects without running the task
  - `StuckOperationsTracker`: `waitUntilAvailable` resolves once the count drops below the limit
  - `OutageGuard`: delays of 1, 2, 4, 8, 16, 30, 30 seconds; `isAvailable` is false in between; other errors pass straight through
- [ ] **Step 3:** Write the failing processor tests, with a fake generator and PGlite:
  - success stores the thumbnail, marks the video `done` with its key, and records `succeeded`
  - a missing or changed file records `superseded` and never calls the generator
  - a file that changes during generation is not stored
  - an ordinary failure leaves the video `pending`, and on the last attempt marks it `failed` with the error
  - a permanent failure marks it `failed` on the first attempt
  - with `unfinishedAttempts` 2, the job runs alone; with 3, it is marked `failed` without running
  - storage that is unavailable twice and then recovers ends in `done` after one attempt
  - a source that disconnects during ffmpeg and returns ends in `done` after one attempt
  - an interruption records `interrupted` and leaves the video `pending` with a counter of 0
- [ ] **Step 4:** Run `pnpm test`. Expected: the new specs FAIL.
- [ ] **Step 5:** Implement in the order of section 6 of the spec, then run `pnpm check`. Expected: PASS.
- [ ] **Step 6:** Commit `feat(thumbnail): generate thumbnails with timeouts and recovery`.

---

### Task 7: Real file system, ffmpeg and local storage

**Files:** Create `src/modules/file-system/Node.file-system.ts`, `Deadline.file-system.ts`, `src/modules/thumbnail/Ffmpeg.process.ts`, `src/modules/storage/Local.storage.ts`, `test/contract/describeStorage.ts`, `test/unit/Local.storage.spec.ts`, `test/unit/Node.file-system.spec.ts`, `test/unit/Deadline.file-system.spec.ts`, `test/integration/Ffmpeg.process.spec.ts`

**Produces:**

```ts
class NodeFileSystem implements FileSystemInterface {}
class DeadlineFileSystem implements FileSystemInterface {
  constructor(fileSystem: FileSystemInterface, stuck: StuckOperationsTracker, deadlineMs: number)
}
class LocalStorage implements ThumbnailStorageInterface {
  constructor(outputDir: string)
}
export const createFfmpegStarter: (ffmpegPath: string) => StartThumbnailProcess
export const assertFfmpegAvailable: (ffmpegPath: string) => Promise<void>
export const describeStorage: (name: string, createStorage: () => Promise<ThumbnailStorageInterface>) => void
```

- [ ] **Step 1:** Write the shared storage suite: `store` then `exists` is true; storing again replaces the content; `delete` removes it, and deleting a missing key succeeds; keys with spaces, `#`, `?`, `%` and non-Latin characters work.
- [ ] **Step 2:** Write the remaining failing tests:
  - `LocalStorage`: leaves no temporary file behind after success or failure; a 255-byte file name fails with an ordinary error; an output path blocked by a regular file throws `UnavailableException`
  - `NodeFileSystem`: reports symlinks as `other`; returns `null` for a missing file; returns whole milliseconds
  - `DeadlineFileSystem`: a call that never returns fails after 30 seconds and is counted as stuck until it returns
  - ffmpeg integration: normal, portrait, 0.2-second and `od:d -name.mp4` videos produce a JPEG 640 pixels wide; corrupt, truncated, empty and audio-only files are permanent failures; a missing binary fails `assertFfmpegAvailable`
- [ ] **Step 3:** Run `pnpm test && pnpm test:integration Ffmpeg`. Expected: FAIL.
- [ ] **Step 4:** Implement. `LocalStorage` maps `ENOSPC`, `EIO`, `EROFS`, `EACCES`, `ENOTDIR`, `ESTALE` and `ENOTCONN` to `UnavailableException`. ffmpeg uses `spawn` with the arguments in section 6 of the spec, keeps only the last 4 KB of stderr, and kills with `SIGKILL`.
- [ ] **Step 5:** Run `pnpm check && pnpm test:integration Ffmpeg`. Expected: PASS.
- [ ] **Step 6:** Commit `feat: add node file system, ffmpeg and local storage`.

---

### Task 8: `thumbs run`

**Files:** Create `src/cli.ts`, `src/program.ts`, `src/commands/Run.command.ts`, `src/common/config/App.config.ts`, `src/common/logger/createLogger.ts`, `src/common/utils/runCommand.ts`, `createShutdownSignal.ts`, `src/modules/database/Database.lock.ts`, `src/modules/thumbnail/RunSummary.observer.ts`, `scripts/generate-samples.sh`, `test/unit/App.config.spec.ts`, `test/unit/Database.lock.spec.ts`, `test/integration/Run.command.spec.ts`

**Produces:**

```ts
export const loadConfig: (flags: Record<string, unknown>, environment: NodeJS.ProcessEnv) => AppConfig
export const runCommand: (task: (signal: AbortSignal) => Promise<ExitCode>) => Promise<void>
enum ExitCode { SUCCESS = 0, PARTIAL = 1, UNABLE = 2 }
class DatabaseLock {
  public static acquire(dataDir: string): Promise<DatabaseLock>
  public release(): Promise<void>
}
```

- Flags win over the environment, which wins over `.env`. Concurrency is 1 to 32, defaulting to half the CPU cores.
- `cli.ts` sets `UV_THREADPOOL_SIZE` to 64 unless it is already set, then imports `program.ts` dynamically. The order matters, because Node reads the value once.
- The lock file holds the process ID. A lock whose process no longer exists is taken over.

- [ ] **Step 1:** Write the failing unit tests for the defaults and errors in the settings table of the spec, the lock being refused while its owner is alive, and the lock being taken over after its owner died.
- [ ] **Step 2:** Write the failing integration tests, running the built program as a child process on generated samples:
  - valid samples get thumbnails in mirrored folders, a corrupt one is reported, exit code 1
  - a second run starts no ffmpeg process, mentions the earlier failure and exits with 0, because the exit code covers only what happened in that run
  - a changed video is processed again
  - a missing source folder, a missing ffmpeg and a different source folder each exit with 2 and a one-line message
  - `SIGINT` during a run exits within the deadline, and the next run finishes the rest
  - a run killed with `SIGKILL` can be started again straight away
- [ ] **Step 3:** Run `pnpm test:integration Run.command`. Expected: FAIL.
- [ ] **Step 4:** Implement. `generate-samples.sh <folder>` creates landscape, portrait, short, black-intro, corrupt and audio-only files, one in a subfolder and one with an uppercase extension.
- [ ] **Step 5:** Run `pnpm check && pnpm test:integration Run.command`. Expected: PASS. Open one thumbnail and look at it.
- [ ] **Step 6:** Commit `feat: add run command`.

---

### Task 9: `--watch`, `status` and `retry-failed`

**Files:** Create `src/modules/scanner/Watch.service.ts`, `src/commands/Status.command.ts`, `RetryFailed.command.ts`, `src/common/utils/formatStatus.ts`, and specs. Modify `Video.repository.ts`, `Run.command.ts`, `program.ts`.

**Produces:**

```ts
class WatchService {
  constructor(scan: () => Promise<ScanSummary>, options: { intervalMs: 60_000 }, logger: Logger)
  public watch(signal: AbortSignal): Promise<void>
}
VideoRepository.retryFailed(): Promise<number>
VideoRepository.countByStatus(): Promise<Record<VideoStatus, number>>
VideoRepository.listFailures(limit: number): Promise<VideoFailure[]>
export type VideoFailure = { path: string; error: string; attempts: number }
export const formatStatus: (counts: Record<VideoStatus, number>, failures: VideoFailure[]) => string
```

- [ ] **Step 1:** Write the failing tests:
  - the interval starts after a scan ends, so a 90-second scan is never overlapped
  - an unreadable source rejects on the first scan and is only logged on later ones
  - an abort during the wait returns immediately
  - `retryFailed` returns the count, sets `pending`, clears the error and the counter
  - `formatStatus` produces exactly the sample in section 7 of the spec
  - integration: `run --watch` picks up a video added after it started
- [ ] **Step 2:** Run `pnpm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. `--watch` sets a settle time of 10 seconds, and `--interval` and `--settle` override the defaults. `attempts` in `listFailures` counts attempts for the current version only.
- [ ] **Step 4:** Run `pnpm check && pnpm test:integration`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add watch mode, status and retry-failed`.

---

### Task 10: Redis, Postgres and separate workers

**Files:** Create `src/modules/queue/BullMq.producer.ts`, `BullMq.consumer.ts`, `src/commands/Scan.command.ts`, `Worker.command.ts`, `Migrate.command.ts`, `test/contract/BullMq.queue.spec.ts`, `test/integration/Postgres.catalog.spec.ts`, `test/integration/Worker.crash.spec.ts`. Modify `createDatabase.ts`, `program.ts`.

**Consumes:** `describeQueue`, `ProcessJob`, `DatabaseConnection`

**Produces:**

```ts
class BullMqProducer implements JobProducerInterface {
  constructor(redisUrl: string, options: Pick<QueueOptions, 'maxAttempts' | 'backoffMs'>)
}
class BullMqConsumer implements JobConsumerInterface {
  constructor(redisUrl: string, options: QueueOptions & { lockDurationMs: 30_000; stalledIntervalMs: 30_000 })
  public ping(): Promise<void>
}
```

- Job options: `jobId`, `attempts`, `backoff: { type: 'exponential', delay, jitter: 0.5 }`, `removeOnComplete: true`, `removeOnFail: true`. Worker option: `maxStalledCount: 10`.
- `PermanentException` becomes BullMQ's `UnrecoverableError`.
- `stop` calls `pause(true)`, waits for active jobs up to the deadline, then aborts them and calls `close(true)`. It must not call `close()` first, because BullMQ ignores a second call.
- An interrupted job's promise is left unsettled, so BullMQ records no outcome and hands the job over when its lock expires.
- Database errors that mean "unavailable" (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, SQLSTATE class 08, `57P01` to `57P03`, `53300`) become `UnavailableException`. Drizzle wraps them, so the check follows `cause`.

- [ ] **Step 1:** Write the failing tests. The contract suite runs against a Redis container. The repository specs from Task 3 run again on a Postgres container.
- [ ] **Step 2:** Write the failing crash tests, with a 2-second lock and stall interval and an ffmpeg stand-in script:
  - two workers, one killed with `SIGKILL` mid-job: the other finishes it, and the attempts are one empty and one `succeeded`
  - a video whose stand-in kills its worker every time, beside three healthy ones, with workers restarted: after three crashes it is `failed`, and the healthy ones are `done`
  - `SIGTERM` past the deadline records `interrupted`, and another worker finishes the job
- [ ] **Step 3:** Run `pnpm test:contract BullMq && pnpm test:integration Worker Postgres`. Expected: FAIL.
- [ ] **Step 4:** Implement, then run the same commands and `pnpm check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add scan and worker commands over redis`.

---

### Task 11: S3 storage

**Files:** Create `src/modules/storage/S3.storage.ts`, `createStorage.ts`, `test/contract/S3.storage.spec.ts`, `test/integration/Outage.spec.ts`. Modify `App.config.ts` and the commands to use `createStorage`.

**Produces:**

```ts
class S3Storage implements ThumbnailStorageInterface {
  constructor(client: S3Client, options: { bucket: string; prefix: string })
}
export const createStorage: (config: AppConfig) => ThumbnailStorageInterface
```

Settings: `S3_BUCKET`, `S3_PREFIX`, `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`. Credentials come from the SDK's standard chain.

- [ ] **Step 1:** Write the failing tests: `describeStorage` against a SeaweedFS container; network errors, 5xx, 429, 403 and a missing bucket throw `UnavailableException`; other 4xx responses throw ordinary errors; the stored object has content type `image/jpeg`.
- [ ] **Step 2:** Write the failing outage test: pause the storage container during a run of ten videos, resume it, and expect ten `done`, none `failed`, and one attempt each.
- [ ] **Step 3:** Run `pnpm test:contract S3 && pnpm test:integration Outage`. Expected: FAIL.
- [ ] **Step 4:** Implement with a request timeout of 30 seconds, then rerun with `pnpm check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(storage): add s3 storage`.

---

### Task 12: Metrics, Docker Compose and CI

**Files:** Create `src/modules/metrics/Metrics.observer.ts`, `Metrics.server.ts`, `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `.env.example`, `.github/workflows/ci.yml`, `test/unit/Metrics.server.spec.ts`. Modify `Worker.command.ts`.

**Consumes:** `ProcessingObserverInterface`, `OutageGuard.isAvailable`, `StuckOperationsTracker`, `ping()`

**Produces:** `GET /metrics`, `/health/live` and `/health/ready` on `METRICS_PORT` (default 9464).

- Metrics: `thumbnails_processed_total{result}`, `thumbnails_duration_seconds`, `thumbnails_active`, `thumbnails_waiting`, `thumbnails_stuck`.

- [ ] **Step 1:** Write the failing tests: `/health/live` is always 200; `/health/ready` is 503, naming the cause, when Redis or Postgres does not answer within 2 seconds, during a storage outage, or at the stuck limit; `/metrics` shows counts after `jobFinished`; an unknown path is 404.
- [ ] **Step 2:** Run `pnpm test Metrics`. Expected: FAIL. Implement and rerun. Expected: PASS.
- [ ] **Step 3:** Write the Dockerfile (multi-stage, `node:24-slim` with ffmpeg, runs as `node`) and Compose services `redis` (append-only, `noeviction`), `postgres`, `seaweedfs`, `bucket`, `migrate`, `scan` and `worker`. Pin image versions. Give long-running services health checks, and make `migrate` and `bucket` complete before `scan` and `worker` start.
- [ ] **Step 4:** Run `./scripts/generate-samples.sh samples && docker compose up --build --scale worker=3`. Expected: `docker compose exec scan thumbs status` lists the corrupt and audio-only samples as failed and all others as done.
- [ ] **Step 5:** Write the workflow with parallel jobs for lint and types, unit, contract, and integration tests.
- [ ] **Step 6:** Run `pnpm check`. Commit `feat: add metrics, compose setup and ci`.

---

### Task 13: `thumbs prune`

**Files:** Create `src/modules/catalog/Prune.service.ts`, `src/commands/Prune.command.ts`, `test/unit/Prune.service.spec.ts`. Modify `Video.repository.ts`, `program.ts`.

**Produces:**

```ts
class PruneService {
  constructor(dependencies: { videos; storage; fileSystem; sourceFolder; logger }, options: { retentionDays: 7; maxMissingRatio: 0.1; minMissingCount: 10 })
  public prune(options: { sourceDir: string; apply: boolean; force: boolean }): Promise<PruneSummary>
}
export type PruneSummary = { removable: string[]; removed: number; isBlocked: boolean; missing: number; total: number }
VideoRepository.countMissing(): Promise<{ missing: number; total: number }>
VideoRepository.listRemovable(missingBefore: Date): Promise<VideoRecord[]>
VideoRepository.clearMissing(id: number): Promise<void>
VideoRepository.remove(id: number): Promise<void>
```

- [ ] **Step 1:** Write the failing tests:
  - without `apply`, it lists removable videos and deletes nothing
  - a video missing for 6 days is kept, and one missing for 8 days is removed from storage and database
  - 11 of 100 missing is blocked; 11 of 110 and 5 of 20 are not; `force` overrides the block
  - an empty or unreadable source folder always stops it, even with `force`
  - the limit counts every missing video, not only those older than 7 days
  - a file that exists again at the last check is kept and unmarked
  - if storage fails, the row stays, and running again completes the removal
- [ ] **Step 2:** Run `pnpm test Prune`. Expected: FAIL. Implement and rerun with `pnpm check`. Expected: PASS. A blocked prune exits with 2.
- [ ] **Step 3:** Commit `feat: add prune command`.

---

### Task 14: README

**Files:** Create `README.md`. Modify `docs/design.md` where the code ended up different.

- [ ] **Step 1:** Write the README: what it does, a quick start with `thumbs run`, the Compose demo, commands and settings, how to run each test suite, how to add a storage or queue backend, decisions and trade-offs, known limits, next steps (the spec's non-goals), and the marker file suggestion for `prune`.
- [ ] **Step 2:** Follow both quick starts from a fresh clone in a temporary folder, copying the commands exactly. Expected: both work as written.
- [ ] **Step 3:** Run `pnpm check`, `pnpm test:contract` and `pnpm test:integration` in parallel. Expected: PASS.
- [ ] **Step 4:** Commit `docs: add readme`.
