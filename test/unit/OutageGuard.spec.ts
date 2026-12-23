import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import InterruptedException from '#src/shared/exceptions/InterruptedException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import OutageGuard from '#src/shared/resilience/OutageGuard'
import OutageTimeoutException from '#src/shared/resilience/OutageTimeoutException'
import { silentLogger } from '#test/helpers/silentLogger'

const { signal } = new AbortController()

describe('OutageGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const createGuard = (maxWaitMs = Infinity) =>
    new OutageGuard({ maxWaitMs, initialDelayMs: 1_000, maxDelayMs: 30_000, interruptGraceMs: 1_000 }, silentLogger)

  it('waits longer before each try, up to 30 seconds', async () => {
    const times: number[] = []
    const startedAt = Date.now()

    void createGuard().run(() => {
      times.push((Date.now() - startedAt) / 1_000)

      return Promise.reject(new UnavailableException('storage is down'))
    }, signal)

    await vi.advanceTimersByTimeAsync(95_000)

    expect(times).toEqual([0, 1, 3, 7, 15, 31, 61, 91])
  })

  it('returns the result once the outage is over', async () => {
    const guard = createGuard()
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new UnavailableException('storage is down'))
      .mockResolvedValue('stored')

    const running = guard.run(operation, signal)

    await vi.advanceTimersByTimeAsync(500)
    expect(guard.isAvailable).toBe(false)

    await vi.advanceTimersByTimeAsync(500)
    await expect(running).resolves.toBe('stored')
    expect(guard.isAvailable).toBe(true)
  })

  it('passes other errors straight through', async () => {
    const operation = vi.fn(() => Promise.reject(new Error('corrupt')))

    await expect(createGuard().run(operation, signal)).rejects.toThrow('corrupt')
    expect(operation).toHaveBeenCalledOnce()
  })

  it('gives up after the maximum wait', async () => {
    const cause = new Error('no space left')
    const guard = createGuard(60_000)
    const running = guard.run(() => Promise.reject(new UnavailableException('storage is down', { cause })), signal)

    running.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(61_000)

    await expect(running).rejects.toThrow(OutageTimeoutException)
    await expect(running).rejects.toMatchObject({ message: 'storage is down', cause })
    expect(guard.isAvailable).toBe(true)
  })

  it('stops waiting when interrupted, but always tries once', async () => {
    const operation = vi.fn(() => Promise.reject(new UnavailableException('storage is down')))

    await expect(createGuard().run(operation, AbortSignal.abort(new InterruptedException()))).rejects.toThrow(
      InterruptedException,
    )
    expect(operation).toHaveBeenCalledOnce()
    await expect(createGuard().run(() => Promise.resolve('stored'), AbortSignal.abort())).resolves.toBe('stored')
  })

  it('stops waiting for an operation that does not finish soon after an interruption', async () => {
    const controller = new AbortController()
    const onSettled = vi.fn()
    const running = createGuard().run(() => new Promise(() => undefined), controller.signal)

    running.catch(onSettled)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onSettled).not.toHaveBeenCalled()

    controller.abort(new InterruptedException())
    await vi.advanceTimersByTimeAsync(999)
    expect(onSettled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(running).rejects.toThrow(InterruptedException)
  })

  it('keeps the result of an operation that finishes soon after an interruption', async () => {
    const controller = new AbortController()
    const operation = Promise.withResolvers<string>()
    const running = createGuard().run(() => operation.promise, controller.signal)

    controller.abort(new InterruptedException())
    await vi.advanceTimersByTimeAsync(500)
    operation.resolve('stored')

    await expect(running).resolves.toBe('stored')
  })

  it('names the ongoing outage', async () => {
    const guard = createGuard()
    const operation = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new UnavailableException('no disk space'))

    await expect(guard.assertAvailable()).resolves.toBeUndefined()

    const running = guard.run(operation, new AbortController().signal)

    await vi.advanceTimersByTimeAsync(0)
    await expect(guard.assertAvailable()).rejects.toThrow('no disk space')

    await vi.advanceTimersByTimeAsync(60_000)
    await running
    await expect(guard.assertAvailable()).resolves.toBeUndefined()
  })
})
