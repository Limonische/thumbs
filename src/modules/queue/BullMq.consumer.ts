import type { Job } from 'bullmq'
import { UnrecoverableError, WaitingError, Worker } from 'bullmq'
import type { Logger } from 'pino'

import { QUEUE_CLOSE_DEADLINE_MS } from '#src/common/constants/Durations.constant'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import PermanentException from '#src/common/exceptions/Permanent.exception'
import { settlesWithin } from '#src/common/utils/settlesWithin'
import { MAX_STALLED_COUNT, QUEUE_NAME } from '#src/modules/queue/constants/Queue.constant'
import type JobConsumerInterface from '#src/modules/queue/interfaces/JobConsumer.interface'
import RedisConnection from '#src/modules/queue/Redis.connection'
import type { ProcessJob } from '#src/modules/queue/types/ProcessJob.type'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export type BullMqConsumerOptions = {
  concurrency: number
  lockDurationMs: number
  stalledIntervalMs: number
}

export default class BullMqConsumer implements JobConsumerInterface {
  private readonly connection: RedisConnection
  private readonly active = new Set<Promise<void>>()
  private readonly shutdown = new AbortController()

  private worker: Worker<ThumbnailJob> | null = null
  private isStopping = false

  constructor(
    redisUrl: string,
    private readonly options: BullMqConsumerOptions,
    logger: Logger,
  ) {
    this.connection = new RedisConnection(redisUrl, { maxRetriesPerRequest: null }, logger)
  }

  public async ping() {
    await this.connection.ping()
  }

  public start(processJob: ProcessJob) {
    const { concurrency, lockDurationMs, stalledIntervalMs } = this.options

    this.worker = new Worker<ThumbnailJob>(QUEUE_NAME, (job, token) => this.run(job, token, processJob), {
      connection: this.connection.client,
      concurrency,
      lockDuration: lockDurationMs,
      stalledInterval: stalledIntervalMs,
      maxStalledCount: MAX_STALLED_COUNT,
    })
    this.worker.on('error', this.connection.reportQueueError)
  }

  public async stop(deadlineMs: number) {
    this.isStopping = true

    if (this.worker) await this.stopWorker(this.worker, deadlineMs)

    this.connection.close()
  }

  private async stopWorker(worker: Worker, deadlineMs: number) {
    await worker.pause(true)

    const activeJobs = Promise.allSettled(this.active)

    if (!(await settlesWithin(activeJobs, deadlineMs))) {
      this.shutdown.abort(new InterruptedException())
      await activeJobs
    }

    await settlesWithin(worker.close(), QUEUE_CLOSE_DEADLINE_MS)
  }

  private async run(job: Job<ThumbnailJob>, token: string | undefined, processJob: ProcessJob) {
    if (this.isStopping) await this.handBack(job, token)

    const attempt = job.attemptsMade + 1
    const isLastAttempt = attempt >= (job.opts.attempts ?? 1)
    const processing = processJob(job.data, { attempt, isLastAttempt, signal: this.shutdown.signal })

    this.active.add(processing)

    try {
      await processing
    } catch (error) {
      if (error instanceof InterruptedException) await this.handBack(job, token)

      if (error instanceof PermanentException) throw new UnrecoverableError(error.message)

      throw error
    } finally {
      this.active.delete(processing)
    }
  }

  private async handBack(job: Job<ThumbnailJob>, token: string | undefined): Promise<never> {
    // If this fails, the job returns to the queue by itself once its lock expires.
    await job.moveToWait(token).catch(() => undefined)

    throw new WaitingError()
  }
}
