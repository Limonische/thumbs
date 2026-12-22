import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FrozenOperationException from '#src/common/exceptions/FrozenOperation.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'

it('is unavailable at the limit and recovers when operations settle', async () => {
  const stuck = new StuckOperationsTracker(2)
  const [first, second] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]

  stuck.track(first.promise)
  await expect(stuck.assertAvailable()).resolves.toBeUndefined()

  stuck.track(second.promise)
  expect(stuck.count).toBe(2)
  expect(stuck.isLimitReached).toBe(true)
  await expect(stuck.assertAvailable()).rejects.toThrow(UnavailableException)

  second.reject(new Error('disconnected'))
  await expect.poll(() => stuck.count).toBe(1)
  await expect(stuck.assertAvailable()).resolves.toBeUndefined()
})

describe('runWithin', () => {
  const pending = () => new Promise<never>(() => undefined)

  let stuck: StuckOperationsTracker

  beforeEach(() => {
    vi.useFakeTimers()
    stuck = new StuckOperationsTracker(2)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const freeze = async (path: string) => {
    const running = stuck.runWithin(30_000, path, pending)

    running.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(running).rejects.toThrow(`${path} did not respond within 30 seconds`)
  }

  it('does not touch a path again while an earlier operation on it is stuck', async () => {
    const operation = vi.fn(() => Promise.resolve('content'))

    await freeze('/videos/trips')

    await expect(stuck.runWithin(30_000, '/videos/trips', operation)).rejects.toThrow(FrozenOperationException)
    expect(operation).not.toHaveBeenCalled()
    expect(stuck.count).toBe(1)
    await expect(stuck.runWithin(30_000, '/videos/other', operation)).resolves.toBe('content')
  })

  it('starts nothing at the limit', async () => {
    const operation = vi.fn(() => Promise.resolve('content'))

    await freeze('/videos/a')
    await freeze('/videos/b')

    await expect(stuck.runWithin(30_000, '/videos/c', operation)).rejects.toThrow(FrozenOperationException)
    expect(operation).not.toHaveBeenCalled()
  })

  it('knows about operations that have not finished, even before they count as stuck', async () => {
    const operation = Promise.withResolvers<undefined>()
    const running = stuck.runWithin(30_000, '/videos/a', () => operation.promise)

    expect(stuck.count).toBe(0)
    expect(stuck.hasUnfinishedOperations).toBe(true)

    operation.resolve(undefined)
    await running
    expect(stuck.hasUnfinishedOperations).toBe(false)
  })
})
