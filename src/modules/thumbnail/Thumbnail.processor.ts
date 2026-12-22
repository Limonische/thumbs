import { join } from 'node:path/posix'

import type { Logger } from 'pino'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import OutageException from '#src/common/exceptions/Outage.exception'
import PermanentException from '#src/common/exceptions/Permanent.exception'
import type ExclusiveLock from '#src/common/services/Exclusive.lock'
import type OutageGuard from '#src/common/services/Outage.guard'
import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { createJobId } from '#src/modules/queue/utils/createJobId'
import { createThumbnailKey } from '#src/common/utils/createThumbnailKey'
import { toError } from '#src/common/utils/toError'
import type AttemptRepository from '#src/modules/catalog/Attempt.repository'
import AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'
import VideoStatus from '#src/modules/catalog/constants/VideoStatus.enum.constant'
import type { AttemptOutcome, StartedAttempt } from '#src/modules/catalog/types/Attempt.type'
import type VideoRepository from '#src/modules/catalog/Video.repository'
import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'
import type SourceFolder from '#src/modules/file-system/Source.folder'
import type { AttemptContext, ProcessJob } from '#src/modules/queue/types/ProcessJob.type'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'
import GenerationTimeoutException from '#src/modules/thumbnail/exceptions/GenerationTimeout.exception'
import type ProcessingObserverInterface from '#src/modules/thumbnail/interfaces/ProcessingObserver.interface'
import type ThumbnailGenerator from '#src/modules/thumbnail/Thumbnail.generator'

export type ThumbnailProcessorDependencies = {
  fileSystem: FileSystemInterface
  source: SourceFolder
  generator: ThumbnailGenerator
  storage: ThumbnailStorageInterface
  videos: VideoRepository
  attempts: AttemptRepository
  lock: ExclusiveLock
  stuck: StuckOperationsTracker
  outages: OutageGuard
  observer: ProcessingObserverInterface
  logger: Logger
}

export type ThumbnailProcessorOptions = {
  sourceDir: string
  maxUnfinishedAttempts: number
}

type JobResult = {
  result: AttemptResult
  isFinal: boolean
  error?: Error
}

export default class ThumbnailProcessor {
  constructor(
    private readonly dependencies: ThumbnailProcessorDependencies,
    private readonly options: ThumbnailProcessorOptions,
  ) {}

  public readonly process: ProcessJob = async (job, context) => {
    const { observer, stuck, outages, logger } = this.dependencies
    const startedAt = performance.now()

    await outages.run(() => stuck.assertAvailable(), context.signal)

    observer.jobStarted()

    const { result, isFinal, error } = await this.processOnce(job, context).catch((error: unknown) =>
      this.createUnrecordedFailure(toError(error), context),
    )

    const durationMs = Math.round(performance.now() - startedAt)

    observer.jobFinished(result, { durationMs, isFinal })
    logger[error ? 'warn' : 'info'](
      { path: job.path, jobId: createJobId(job), attempt: context.attempt, result, durationMs, error },
      'Processed a video',
    )

    if (error) throw error
  }

  private async processOnce(job: ThumbnailJob, context: AttemptContext): Promise<JobResult> {
    const { videos, lock, outages } = this.dependencies
    const { maxUnfinishedAttempts } = this.options
    const unfinishedAttempts = await outages.run(() => videos.getUnfinishedAttempts(job), context.signal)

    if (unfinishedAttempts === null) return { result: AttemptResult.SUPERSEDED, isFinal: true }

    if (unfinishedAttempts >= maxUnfinishedAttempts) {
      const message = `the worker stopped ${unfinishedAttempts} times while processing this video`

      await outages.run(() => videos.fail(job, message), context.signal)

      return { result: AttemptResult.FAILED, isFinal: true }
    }

    const attempt = () => this.attempt(job, context)

    return unfinishedAttempts === maxUnfinishedAttempts - 1
      ? await lock.runExclusive(attempt, context.signal)
      : await lock.runShared(attempt, context.signal)
  }

  private async attempt(job: ThumbnailJob, context: AttemptContext): Promise<JobResult> {
    const { attempts, outages } = this.dependencies
    const attempt = await outages.run(() => attempts.start(job), context.signal)

    if (!attempt) return { result: AttemptResult.SUPERSEDED, isFinal: true }

    try {
      const outcome = await this.createThumbnail(job, context.signal)

      await outages.run(() => attempts.finish(attempt, outcome), context.signal)

      return { result: outcome.result, isFinal: true }
    } catch (error) {
      return await this.recordFailure(attempt, toError(error), context)
    }
  }

  private async createThumbnail(job: ThumbnailJob, signal: AbortSignal): Promise<AttemptOutcome> {
    const { outages, storage } = this.dependencies

    const thumbnail = await outages.run(() => this.generate(job, signal), signal)

    if (!thumbnail) return { result: AttemptResult.SUPERSEDED }

    try {
      if (!(await outages.run(() => this.isCurrent(job), signal))) return { result: AttemptResult.SUPERSEDED }

      const thumbnailKey = createThumbnailKey(job.path)

      await outages.run(() => storage.store(thumbnailKey, thumbnail.filePath), signal)

      return {
        result: AttemptResult.SUCCEEDED,
        video: { status: VideoStatus.DONE, thumbnailKey, thumbnailLocation: storage.location },
      }
    } finally {
      await thumbnail.dispose()
    }
  }

  private async generate(job: ThumbnailJob, signal: AbortSignal) {
    const { generator, source } = this.dependencies

    if (!(await this.isCurrent(job))) return null

    try {
      return await generator.generate(this.getVideoPath(job), signal)
    } catch (error) {
      if (!this.isInterruption(error)) await source.assertAvailable()

      throw error
    }
  }

  private async isCurrent(job: ThumbnailJob) {
    const info = await this.readInfo(job)

    return info?.size === job.size && info.modifiedAt === job.modifiedAt
  }

  private async readInfo(job: ThumbnailJob) {
    const { fileSystem, source } = this.dependencies

    const info = await fileSystem.getFileInfo(this.getVideoPath(job)).catch(async (error: unknown) => {
      await source.assertAvailable()

      throw error
    })

    if (!info) await source.assertAvailable()

    return info
  }

  private async recordFailure(attempt: StartedAttempt, error: Error, context: AttemptContext): Promise<JobResult> {
    const { attempts, outages, logger } = this.dependencies

    if (this.isInterruption(error)) {
      await attempts.finish(attempt, { result: AttemptResult.INTERRUPTED }).catch((finishError: unknown) => {
        logger.warn({ path: attempt.job.path, error: finishError }, 'Could not record an interruption')
      })

      return { result: AttemptResult.INTERRUPTED, isFinal: false, error }
    }

    const isFinal = context.isLastAttempt || error instanceof PermanentException
    const result = error instanceof GenerationTimeoutException ? AttemptResult.TIMED_OUT : AttemptResult.FAILED

    await outages.run(
      () =>
        attempts.finish(attempt, {
          result,
          errorOutput: ('errorOutput' in error && String(error.errorOutput)) || error.message,
          ...(isFinal && { video: { status: VideoStatus.FAILED, error: error.message } }),
        }),
      context.signal,
    )

    return { result, isFinal, error }
  }

  private getVideoPath({ path }: ThumbnailJob) {
    return join(this.options.sourceDir, path)
  }

  private createUnrecordedFailure(error: Error, { isLastAttempt }: AttemptContext): JobResult {
    if (this.isInterruption(error)) return { result: AttemptResult.INTERRUPTED, isFinal: false, error }

    return { result: AttemptResult.FAILED, isFinal: isLastAttempt, error }
  }

  private isInterruption(error: unknown) {
    return error instanceof InterruptedException || error instanceof OutageException
  }
}
