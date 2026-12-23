import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProcessJob } from '#src/infrastructure/queue/JobConsumerInterface'
import MemoryQueue from '#src/infrastructure/queue/MemoryQueue'
import { describeQueue } from '#test/contract/describeQueue'

const job = { videoId: 1, path: 'a.mp4', size: 1, modifiedAt: 1, widths: [640] }

describeQueue('memory', options => {
  const queue = new MemoryQueue(options)

  return Promise.resolve({ producer: queue, consumer: queue, close: () => queue.stop(0) })
})

describe('MemoryQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('doubles the delay before each retry and shortens it by up to half', async () => {
    const queue = new MemoryQueue({ concurrency: 1, maxAttempts: 3, backoffMs: 5_000 })
    const processJob = vi.fn<ProcessJob>().mockRejectedValue(new Error('flaky'))
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)

    queue.start(processJob)
    await queue.enqueue([job])

    await vi.advanceTimersByTimeAsync(4_999)
    expect(processJob).toHaveBeenCalledTimes(1)

    random.mockReturnValue(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(processJob).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(processJob).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(processJob).toHaveBeenCalledTimes(3)
  })

  it('tries a job 3 times by default', async () => {
    const queue = new MemoryQueue({ concurrency: 1 })
    const processJob = vi.fn<ProcessJob>().mockRejectedValue(new Error('flaky'))

    queue.start(processJob)
    await queue.enqueue([job])
    await vi.advanceTimersByTimeAsync(60_000)

    expect(processJob.mock.calls.map(([, { isLastAttempt }]) => isLastAttempt)).toEqual([false, false, true])
  })

  it('is idle when it has no jobs', async () => {
    const queue = new MemoryQueue({ concurrency: 1, maxAttempts: 3, backoffMs: 5_000 })

    await expect(queue.waitUntilIdle()).resolves.toBeUndefined()
  })

  it('is idle only after retries have finished', async () => {
    const queue = new MemoryQueue({ concurrency: 1, maxAttempts: 2, backoffMs: 5_000 })
    const onIdle = vi.fn()

    queue.start(() => Promise.reject(new Error('flaky')))
    await queue.enqueue([job])
    void queue.waitUntilIdle().then(onIdle)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(onIdle).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(3_000)
    expect(onIdle).toHaveBeenCalled()
  })

  it('stops even if a job ignores the interruption', async () => {
    const queue = new MemoryQueue({ concurrency: 1, maxAttempts: 2, backoffMs: 5_000 })
    const onStopped = vi.fn()

    queue.start(() => new Promise(() => undefined))
    await queue.enqueue([job])
    void queue.stop(1_000).then(onStopped)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(onStopped).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(onStopped).toHaveBeenCalled()
  })

  it('stops waiting for idle when stopped', async () => {
    const queue = new MemoryQueue({ concurrency: 1, maxAttempts: 2, backoffMs: 5_000 })

    await queue.enqueue([job])

    const waiting = queue.waitUntilIdle()

    await queue.stop(0)
    await expect(waiting).resolves.toBeUndefined()
  })
})
