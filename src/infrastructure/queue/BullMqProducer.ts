import { Queue } from 'bullmq'
import type { Logger } from 'pino'

import { createJobId } from '#src/infrastructure/queue/createJobId'
import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import { CLOSE_DEADLINE_MS, MAX_ATTEMPTS, RETRY_BACKOFF_MS } from '#src/infrastructure/queue/limits'
import RedisConnection, { createQueueName } from '#src/infrastructure/queue/RedisConnection'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import { settlesWithin } from '#src/shared/utils/waiting'

const MAX_RETRIES_PER_REQUEST = 20

export type BullMqProducerOptions = {
  libraryId: string
  maxAttempts?: number
  backoffMs?: number
}

export default class BullMqProducer implements JobProducerInterface {
  private readonly connection: RedisConnection
  private readonly queue: Queue<ThumbnailJob>

  constructor(
    redisUrl: string,
    { libraryId, maxAttempts = MAX_ATTEMPTS, backoffMs = RETRY_BACKOFF_MS }: BullMqProducerOptions,
    logger: Logger,
  ) {
    this.connection = new RedisConnection(redisUrl, { maxRetriesPerRequest: MAX_RETRIES_PER_REQUEST }, logger)
    this.queue = new Queue(createQueueName(libraryId), {
      connection: this.connection.client,
      defaultJobOptions: {
        attempts: maxAttempts,
        backoff: { type: 'exponential', delay: backoffMs, jitter: 0.5 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    })
    this.queue.on('error', error => {
      this.connection.reportQueueError(error)
    })
  }

  public async enqueue(jobs: ThumbnailJob[]) {
    await this.request(() =>
      this.queue.addBulk(jobs.map(job => ({ name: 'generate', data: job, opts: { jobId: createJobId(job) } }))),
    )
  }

  public async countWaiting() {
    return this.request(() => this.queue.getJobCountByTypes('waiting', 'delayed'))
  }

  public async close() {
    await settlesWithin(this.queue.close(), CLOSE_DEADLINE_MS)
    this.connection.close()
  }

  private async request<T>(operation: () => Promise<T>) {
    try {
      return await operation()
    } catch (error) {
      throw new UnavailableException('Cannot use the queue in Redis', { cause: error })
    }
  }
}
