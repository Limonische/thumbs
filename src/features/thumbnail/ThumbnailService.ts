import type { Logger } from 'pino'

import GenerationTimeoutException from '#src/features/thumbnail/GenerationTimeoutException'
import type ThumbnailGenerator from '#src/features/thumbnail/ThumbnailGenerator'
import type { ThumbnailImage } from '#src/features/thumbnail/ThumbnailProcessInterface'
import type AttemptRepository from '#src/infrastructure/database/AttemptRepository'
import type { AttemptOutcome, StartedAttempt } from '#src/infrastructure/database/AttemptRepository'
import AttemptResult from '#src/infrastructure/database/AttemptResult'
import type { VideoRecord } from '#src/infrastructure/database/schema'
import type VideoRepository from '#src/infrastructure/database/VideoRepository'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import type SourceFolder from '#src/infrastructure/filesystem/SourceFolder'
import type ProcessingObserverInterface from '#src/infrastructure/metrics/ProcessingObserverInterface'
import { createJobId } from '#src/infrastructure/queue/createJobId'
import type { AttemptContext } from '#src/infrastructure/queue/JobConsumerInterface'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'
import { createThumbnailKey } from '#src/infrastructure/storage/createThumbnailKey'
import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import PermanentException from '#src/shared/exceptions/PermanentException'
import type CrashGuard from '#src/shared/resilience/CrashGuard'
import type OutageGuard from '#src/shared/resilience/OutageGuard'
import OutageTimeoutException from '#src/shared/resilience/OutageTimeoutException'
import type StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
import { toError } from '#src/shared/utils/errors'

export type ThumbnailServiceDependencies = {
  sourceFolder: SourceFolder
  generator: ThumbnailGenerator
  storage: ThumbnailStorageInterface
  videos: VideoRepository
  attempts: AttemptRepository
  crashes: CrashGuard
  stuck: StuckOperationsTracker
  outages: OutageGuard
  observer: ProcessingObserverInterface
  logger: Logger
}

type JobResult = {
  result: AttemptResult
  isFinal: boolean
  error?: Error
}

export default class ThumbnailService {
  constructor(private readonly dependencies: ThumbnailServiceDependencies) {}

  public async process(job: ThumbnailJob, context: AttemptContext) {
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
    const { videos, crashes, outages } = this.dependencies
    const video = await outages.run(() => videos.findByJob(job), context.signal)

    if (!video || this.isFinished(video, job)) return { result: AttemptResult.SUPERSEDED, isFinal: true }

    const { unfinishedAttempts } = video

    if (crashes.isLimitReached(unfinishedAttempts)) {
      const message = `the worker stopped ${unfinishedAttempts} times while processing this video`

      await outages.run(() => videos.fail(job, message), context.signal)

      return { result: AttemptResult.FAILED, isFinal: true }
    }

    return crashes.run(unfinishedAttempts, () => this.attempt(job, context), context.signal)
  }

  private isFinished({ status, thumbnailWidths }: VideoRecord, { widths }: ThumbnailJob) {
    if (status === VideoStatus.DONE) return widths.every(width => thumbnailWidths.includes(width))

    return status === VideoStatus.FAILED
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
      return this.recordFailure(attempt, toError(error), context)
    }
  }

  private async createThumbnail(job: ThumbnailJob, signal: AbortSignal): Promise<AttemptOutcome> {
    const { outages, storage } = this.dependencies

    const thumbnail = await outages.run(() => this.generate(job, signal), signal)

    if (!thumbnail) return { result: AttemptResult.SUPERSEDED }

    try {
      for (const image of thumbnail.images) {
        const isStored = await outages.run(() => this.storeIfCurrent(job, image), signal)

        if (!isStored) return { result: AttemptResult.SUPERSEDED }
      }

      return {
        result: AttemptResult.SUCCEEDED,
        video: { status: VideoStatus.DONE, thumbnailWidths: job.widths, thumbnailLocation: storage.location },
      }
    } finally {
      await thumbnail.dispose()
    }
  }

  private async generate(job: ThumbnailJob, signal: AbortSignal) {
    const { generator, sourceFolder } = this.dependencies

    if (!(await this.isCurrent(job))) return null

    try {
      return await generator.generate(sourceFolder.getPath(job.path), job.widths, signal)
    } catch (error) {
      if (!this.isInterruption(error)) await sourceFolder.assertAvailable()

      throw error
    }
  }

  private async storeIfCurrent(job: ThumbnailJob, { width, path }: ThumbnailImage) {
    if (!(await this.isCurrent(job))) return false

    await this.dependencies.storage.store(createThumbnailKey(job.path, width), path)

    return true
  }

  private async isCurrent(job: ThumbnailJob) {
    const info = await this.dependencies.sourceFolder.getFileInfo(job.path)

    return info?.size === job.size && info.modifiedAt === job.modifiedAt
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

  private createUnrecordedFailure(error: Error, { isLastAttempt }: AttemptContext): JobResult {
    if (this.isInterruption(error)) return { result: AttemptResult.INTERRUPTED, isFinal: false, error }

    return { result: AttemptResult.FAILED, isFinal: isLastAttempt, error }
  }

  private isInterruption(error: unknown) {
    return error instanceof InterruptedException || error instanceof OutageTimeoutException
  }
}
