import { Queue } from 'bullmq'
import type { Logger } from 'pino'

import { CLOSE_DEADLINE_MS } from '#src/common/constants/Durations.constant'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { createJobId } from '#src/modules/queue/utils/createJobId'
import { createQueueName } from '#src/modules/queue/utils/createQueueName'
import { settlesWithin } from '#src/common/utils/settlesWithin'
import type JobProducerInterface from '#src/modules/queue/interfaces/JobProducer.interface'
import RedisConnection from '#src/modules/queue/Redis.connection'
import type { QueueOptions } from '#src/modules/queue/types/QueueOptions.type'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

const MAX_RETRIES_PER_REQUEST = 20

export type BullMqProducerOptions = Omit<QueueOptions, 'concurrency'> & {
  libraryId: string
}

export default class BullMqProducer implements JobProducerInterface {
  private readonly connection: RedisConnection
  private readonly queue: Queue<ThumbnailJob>

  constructor(redisUrl: string, { libraryId, maxAttempts, backoffMs }: BullMqProducerOptions, logger: Logger) {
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
    this.queue.on('error', this.connection.reportQueueError)
  }

  public async enqueue(jobs: ThumbnailJob[]) {
    await this.request(() =>
      this.queue.addBulk(jobs.map(job => ({ name: 'generate', data: job, opts: { jobId: createJobId(job) } }))),
    )
  }

  public async countWaiting() {
    return await this.request(() => this.queue.getJobCountByTypes('waiting', 'delayed'))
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
