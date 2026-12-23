import { setTimeout as sleep } from 'node:timers/promises'

import type { StartedRedisContainer } from '@testcontainers/redis'
import { Queue } from 'bullmq'
import { Redis } from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import BullMqConsumer from '#src/infrastructure/queue/BullMqConsumer'
import BullMqProducer from '#src/infrastructure/queue/BullMqProducer'
import type { ProcessJob } from '#src/infrastructure/queue/JobConsumerInterface'
import type { QueueOptions } from '#src/infrastructure/queue/MemoryQueue'
import { assertRedisAvailable } from '#src/infrastructure/queue/RedisConnection'
import ConfigurationException from '#src/shared/exceptions/ConfigurationException'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import { describeQueue } from '#test/contract/describeQueue'
import { startRedis, startRedisWithPassword } from '#test/helpers/containers'
import { silentLogger } from '#test/helpers/silentLogger'

const LOCKS = { lockDurationMs: 30_000, stalledIntervalMs: 30_000 }
const OPTIONS = { concurrency: 1, maxAttempts: 3, backoffMs: 20 }
const UNREACHABLE_URL = 'redis://127.0.0.1:1'

const job = { videoId: 1, path: 'a.mp4', size: 1, modifiedAt: 1, widths: [640] }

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

  const createProducer = (options: QueueOptions = OPTIONS, libraryId = 'library') =>
    new BullMqProducer(container.getConnectionUrl(), { ...options, libraryId }, silentLogger)
  const createConsumer = (options: QueueOptions = OPTIONS, libraryId = 'library') =>
    new BullMqConsumer(container.getConnectionUrl(), { ...options, ...LOCKS, libraryId }, silentLogger)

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

  it('ignores jobs of the version without widths', async () => {
    const oldQueue = new Queue('thumbnails-library', { connection: { url: container.getConnectionUrl() } })
    const producer = createProducer()
    const consumer = createConsumer()
    const processJob = vi.fn<ProcessJob>().mockResolvedValue()

    try {
      await oldQueue.add('generate', { videoId: 1, path: 'old.mp4', size: 1, modifiedAt: 1 })
      await producer.enqueue([job])
      consumer.start(processJob)

      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalled()
      })
      await sleep(200)
      expect(processJob.mock.calls.map(([{ path }]) => path)).toEqual(['a.mp4'])
    } finally {
      await consumer.stop(0)
      await Promise.all([producer.close(), oldQueue.close()])
    }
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

    it('ends even if a job ignores the interruption', async () => {
      const processJob = vi.fn<ProcessJob>().mockImplementation(() => new Promise(() => undefined))

      first.start(processJob)
      await producer.enqueue([job])
      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalledOnce()
      })

      const startedAt = performance.now()

      await first.stop(0)
      expect(performance.now() - startedAt).toBeLessThan(5_000)
    })
  })

  it('keeps the jobs of two libraries on one Redis apart', async () => {
    const producer = createProducer(OPTIONS, 'first')
    const [first, second] = [createConsumer(OPTIONS, 'first'), createConsumer(OPTIONS, 'second')]
    const processFirst = vi.fn<ProcessJob>().mockResolvedValue()
    const processSecond = vi.fn<ProcessJob>().mockResolvedValue()

    second.start(processSecond)
    await producer.enqueue([job])
    await sleep(300)
    first.start(processFirst)

    await vi.waitFor(() => {
      expect(processFirst).toHaveBeenCalledOnce()
    })
    expect(processSecond).not.toHaveBeenCalled()
    await Promise.all([first.stop(0), second.stop(0), producer.close()])
  })

  it('reports an unreachable Redis instead of waiting for it', async () => {
    const asserting = assertRedisAvailable(UNREACHABLE_URL)

    await expect(asserting).rejects.toThrow(UnavailableException)
    await expect(asserting).rejects.toThrow('127.0.0.1:1')
  })

  it('confirms that Redis responds', async () => {
    const consumer = createConsumer()

    await expect(consumer.ping()).resolves.toBeUndefined()
    await expect(assertRedisAvailable(container.getConnectionUrl())).resolves.toBeUndefined()
    await consumer.stop(0)
  })
})

describe('a Redis that requires a login', () => {
  const PASSWORD = 'secret'

  let container: StartedRedisContainer

  beforeAll(async () => {
    container = await startRedisWithPassword(PASSWORD)

    const redis = new Redis(container.getConnectionUrl())

    await redis.acl('SETUSER', 'limited', 'on', `>${PASSWORD}`)
    redis.disconnect()
  })

  afterAll(async () => {
    await container.stop()
  })

  const createUrl = (login: string) => `redis://${login}${container.getHost()}:${container.getPort()}`

  it('accepts the right password', async () => {
    await expect(assertRedisAvailable(createUrl(`:${PASSWORD}@`))).resolves.toBeUndefined()
  })

  it.each([
    ['no password', ''],
    ['a wrong password', ':wrong@'],
    ['a user without permissions', `limited:${PASSWORD}@`],
  ])('reports %s as a wrong setting', async (_, login) => {
    const asserting = assertRedisAvailable(createUrl(login))

    await expect(asserting).rejects.toThrow(ConfigurationException)
    await expect(asserting).rejects.toThrow('REDIS_URL')
  })
})
