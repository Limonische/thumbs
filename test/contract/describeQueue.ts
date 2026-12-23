import { setTimeout as sleep } from 'node:timers/promises'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type JobConsumerInterface from '#src/infrastructure/queue/JobConsumerInterface'
import type { AttemptContext, ProcessJob } from '#src/infrastructure/queue/JobConsumerInterface'
import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import type { QueueOptions } from '#src/infrastructure/queue/MemoryQueue'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import PermanentException from '#src/shared/exceptions/PermanentException'

export type QueueUnderTest = {
  producer: JobProducerInterface
  consumer: JobConsumerInterface
  close: () => Promise<void>
}

const WAIT_OPTIONS = { timeout: 5_000, interval: 10 }

const createJobs = (count: number): ThumbnailJob[] =>
  Array.from({ length: count }, (_, index) => ({
    videoId: index,
    path: `${index}.mp4`,
    size: 1,
    modifiedAt: 1,
    widths: [640],
  }))

const waitForAbort = ({ signal }: AttemptContext) =>
  new Promise<void>((_, reject) => {
    signal.addEventListener('abort', () => {
      reject(new InterruptedException())
    })
  })

export const describeQueue = (name: string, createQueue: (options: QueueOptions) => Promise<QueueUnderTest>) => {
  describe(`queue on ${name}`, () => {
    let queue: QueueUnderTest

    const setUp = async (options: Partial<QueueOptions> = {}) => {
      queue = await createQueue({ concurrency: 3, maxAttempts: 3, backoffMs: 20, ...options })

      return queue
    }

    afterEach(async () => {
      await queue.close()
    })

    it('processes every job once, within the concurrency limit', async () => {
      const { producer, consumer } = await setUp({ concurrency: 3 })
      const processed: string[] = []
      let active = 0
      let maxActive = 0

      consumer.start(async ({ path }) => {
        active++
        maxActive = Math.max(maxActive, active)
        await sleep(20)
        active--
        processed.push(path)
      })
      await producer.enqueue(createJobs(10))

      await vi.waitFor(() => {
        expect(processed).toHaveLength(10)
      }, WAIT_OPTIONS)
      expect(new Set(processed).size).toBe(10)
      expect(maxActive).toBe(3)
    })

    it('passes the job through unchanged', async () => {
      const { producer, consumer } = await setUp()
      const processJob = vi.fn<ProcessJob>().mockResolvedValue()
      const job = {
        videoId: 7,
        path: "trips/it's 100% ünïcode.mp4",
        size: 5_000_000_000,
        modifiedAt: 1_700_000_000_123,
        widths: [320, 640],
      }

      consumer.start(processJob)
      await producer.enqueue([job])

      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalledOnce()
      }, WAIT_OPTIONS)
      expect(processJob.mock.calls[0]?.[0]).toEqual(job)
      expect(processJob.mock.calls[0]?.[1]).toMatchObject({ attempt: 1, isLastAttempt: false })
    })

    it('ignores a job that is already waiting or active', async () => {
      const { producer, consumer } = await setUp()
      const processJob = vi.fn<ProcessJob>().mockImplementation(() => sleep(100))

      await producer.enqueue(createJobs(1))
      await producer.enqueue(createJobs(1))
      consumer.start(processJob)

      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalled()
      }, WAIT_OPTIONS)
      await producer.enqueue(createJobs(1))
      await sleep(300)

      expect(processJob).toHaveBeenCalledOnce()
    })

    it.each([
      ['succeeded', () => Promise.resolve()],
      ['failed', () => Promise.reject(new PermanentException('corrupt'))],
    ])('accepts a job again after it %s', async (_, processJob) => {
      const { producer, consumer } = await setUp()
      const spy = vi.fn<ProcessJob>().mockImplementation(processJob)

      consumer.start(spy)
      await producer.enqueue(createJobs(1))
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledOnce()
      }, WAIT_OPTIONS)

      await vi.waitFor(async () => {
        await producer.enqueue(createJobs(1))
        expect(spy.mock.calls.length).toBeGreaterThan(1)
      }, WAIT_OPTIONS)
    })

    it('retries ordinary errors and flags the last attempt', async () => {
      const { producer, consumer } = await setUp()
      const processJob = vi.fn<ProcessJob>().mockRejectedValue(new Error('flaky'))

      consumer.start(processJob)
      await producer.enqueue(createJobs(1))

      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalledTimes(3)
      }, WAIT_OPTIONS)
      await sleep(200)

      expect(processJob.mock.calls.map(([, { attempt, isLastAttempt }]) => [attempt, isLastAttempt])).toEqual([
        [1, false],
        [2, false],
        [3, true],
      ])
    })

    it('does not retry permanent errors', async () => {
      const { producer, consumer } = await setUp()
      const processJob = vi.fn<ProcessJob>().mockRejectedValue(new PermanentException('corrupt'))

      consumer.start(processJob)
      await producer.enqueue(createJobs(1))
      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalled()
      }, WAIT_OPTIONS)
      await sleep(200)

      expect(processJob).toHaveBeenCalledOnce()
    })

    it('counts waiting jobs, including those waiting for a retry', async () => {
      const { producer, consumer } = await setUp({ backoffMs: 60_000 })

      await producer.enqueue(createJobs(4))
      expect(await producer.countWaiting()).toBe(4)

      consumer.start(() => Promise.reject(new Error('flaky')))
      await sleep(300)

      expect(await producer.countWaiting()).toBe(4)
    })

    it('finishes active jobs and starts no new ones when stopped', async () => {
      const { producer, consumer } = await setUp({ concurrency: 1 })
      const finished: string[] = []
      const processJob = vi.fn<ProcessJob>().mockImplementation(async ({ path }) => {
        await sleep(100)
        finished.push(path)
      })

      consumer.start(processJob)
      await producer.enqueue(createJobs(3))
      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalledOnce()
      }, WAIT_OPTIONS)
      await consumer.stop(1_000)
      await sleep(200)

      expect(finished).toHaveLength(1)
      expect(processJob).toHaveBeenCalledOnce()
    })

    it('interrupts jobs that outlast the deadline, without retrying them', async () => {
      const { producer, consumer } = await setUp()
      const processJob = vi.fn<ProcessJob>().mockImplementation((_, context) => waitForAbort(context))

      consumer.start(processJob)
      await producer.enqueue(createJobs(1))
      await vi.waitFor(() => {
        expect(processJob).toHaveBeenCalled()
      }, WAIT_OPTIONS)
      await consumer.stop(0)
      await sleep(200)

      expect(processJob).toHaveBeenCalledOnce()
      expect(processJob.mock.calls[0]?.[1].signal.aborted).toBe(true)
    })
  })
}
