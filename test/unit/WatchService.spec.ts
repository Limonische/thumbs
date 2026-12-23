import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WatchService from '#src/features/scan/WatchService'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import SourceUnreadableException from '#src/infrastructure/filesystem/SourceUnreadableException'
import { silentLogger } from '#test/helpers/silentLogger'

const wait = (durationMs: number) => new Promise<void>(resolve => setTimeout(resolve, durationMs))

describe('WatchService', () => {
  let controller: AbortController

  beforeEach(() => {
    vi.useFakeTimers()
    controller = new AbortController()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const createService = (scan: () => Promise<unknown>) => new WatchService(scan, { intervalMs: 60_000 }, silentLogger)

  it('counts the interval from the end of the previous scan', async () => {
    const startedAt = Date.now()
    const starts: number[] = []

    void createService(async () => {
      starts.push((Date.now() - startedAt) / 1_000)
      await wait(90_000)
    }).watch(controller.signal)

    await vi.advanceTimersByTimeAsync(310_000)

    expect(starts).toEqual([0, 150, 300])
  })

  it('fails when the first scan fails', async () => {
    const error = new SourceUnreadableException('/videos', new Error('missing'))

    await expect(createService(() => Promise.reject(error)).watch(controller.signal)).rejects.toThrow(error)
  })

  it('continues when a later scan fails', async () => {
    const scan = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new SourceUnreadableException('/videos', new Error('disconnected')))
      .mockResolvedValue(undefined)

    void createService(scan).watch(controller.signal)
    await vi.advanceTimersByTimeAsync(120_000)

    expect(scan).toHaveBeenCalledTimes(3)
  })

  it('ends immediately when stopped between scans', async () => {
    const scan = vi.fn(() => Promise.resolve())
    const watching = createService(scan).watch(controller.signal)

    await vi.advanceTimersByTimeAsync(1_000)
    controller.abort(new InterruptedException())

    await expect(watching).resolves.toBeUndefined()
    expect(scan).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
