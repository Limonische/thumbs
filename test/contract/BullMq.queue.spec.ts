import { setTimeout as sleep } from 'node:timers/promises'

import type { StartedRedisContainer } from '@testcontainers/redis'
import { Redis } from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import BullMqConsumer from '#src/modules/queue/BullMq.consumer'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import type { ProcessJob } from '#src/modules/queue/types/ProcessJob.type'
import type { QueueOptions } from '#src/modules/queue/types/QueueOptions.type'
import { startRedis } from '#test/containers'
import { describeQueue } from '#test/contract/describeQueue'
import { silentLogger } from '#test/fakes/silentLogger'

const LOCKS = { lockDurationMs: 30_000, stalledIntervalMs: 30_000 }
const OPTIONS = { concurrency: 1, maxAttempts: 3, backoffMs: 20 }
const UNREACHABLE_URL = 'redis://127.0.0.1:1'

const job = { videoId: 1, path: 'a.mp4', size: 1, modifiedAt: 1 }

describe('BullMQ', () => {
  let container: StartedRedisContainer
  let redis: Redis

  beforeAll(async () => {
    container = await startRedis()
    redis = new Redis(container.getConnectionUrl())
  })

  beforeEach(async () => {
    await redis.flushall()
  })

  afterAll(async () => {
    redis.disconnect()
    await container.stop()
  })

  const createProducer = (options: QueueOptions = OPTIONS) =>
    new BullMqProducer(container.getConnectionUrl(), options, silentLogger)
  const createConsumer = (options: QueueOptions = OPTIONS) =>
    new BullMqConsumer(container.getConnectionUrl(), { ...options, ...LOCKS }, silentLogger)

  describeQueue('BullMQ', options => {
    const producer = createProducer(options)
    const consumer = createConsumer(options)

    return Promise.resolve({
      producer,
      consumer,
      close: async () => {
        await consumer.stop(0)
        await producer.close()
      },
    })
  })

  describe('shutdown', () => {
    let producer: BullMqProducer
    let first: BullMqConsumer
    let second: BullMqConsumer

    beforeEach(() => {
      producer = createProducer()
      first = createConsumer()
      second = createConsumer()
    })

    afterEach(async () => {
      await Promise.all([first.stop(0), second.stop(0)])
      await producer.close()
    })

    it('hands an interrupted job to another worker right away, without using up an attempt', async () => {
      const interrupted = vi.fn<ProcessJob>().mockImplementation(
        (_, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new InterruptedException())
            })
          }),
      )
      const processJob = vi.fn<ProcessJob>().mockResolvedValue()

      first.start(interrupted)
      await producer.enqueue([job])
      await vi.waitFor(() => {
        expect(interrupted).toHaveBeenCalledOnce()
      })
      await first.stop(0)
      second.start(processJob)

      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalledOnce()
      })
      expect(processJob.mock.calls[0]?.[1]).toMatchObject({ attempt: 1 })
    })

    it('reports a job that finishes during shutdown, so that no other worker repeats it', async () => {
      const processJob = vi.fn<ProcessJob>().mockImplementation(() => sleep(100))

      first.start(processJob)
      await producer.enqueue([job])
      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalledOnce()
      })
      await first.stop(5_000)

      expect(await redis.keys('*thumb-*')).toEqual([])
    })
  })

  it('reports an unreachable Redis instead of waiting for it', async () => {
    const producer = new BullMqProducer(UNREACHABLE_URL, OPTIONS, silentLogger)
    const consumer = new BullMqConsumer(UNREACHABLE_URL, { ...OPTIONS, ...LOCKS }, silentLogger)

    await Promise.all([
      expect(producer.ping()).rejects.toThrow(UnavailableException),
      expect(consumer.ping()).rejects.toThrow('127.0.0.1:1'),
    ])
    await Promise.all([producer.close(), consumer.stop(0)])
  })

  it('confirms that Redis responds', async () => {
    const consumer = createConsumer()

    await expect(consumer.ping()).resolves.toBeUndefined()
    await consumer.stop(0)
  })
})
