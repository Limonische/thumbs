import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import DeadlineStorage from '#src/infrastructure/storage/DeadlineStorage'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
import MemoryStorage from '#test/helpers/MemoryStorage'

const DEADLINE_MS = 30_000

let memory: MemoryStorage
let stuck: StuckOperationsTracker
let storage: DeadlineStorage

beforeEach(() => {
  vi.useFakeTimers()
  memory = new MemoryStorage()
  stuck = new StuckOperationsTracker(4)
  storage = new DeadlineStorage(memory, stuck, DEADLINE_MS)
})

afterEach(() => {
  vi.useRealTimers()
})

it('passes results and errors through', async () => {
  expect(storage.location).toBe(memory.location)

  const error = new Error('name too long')

  memory.files.set('a.jpg', Buffer.from('image'))

  expect(await storage.exists('a.jpg')).toBe(true)
  await storage.delete('a.jpg')
  expect(await storage.exists('a.jpg')).toBe(false)

  memory.failNext(error)
  await expect(storage.store('a.jpg', '/tmp/a.jpg')).rejects.toBe(error)
})

it('reports a frozen output folder as an outage and counts it once, however often it is tried', async () => {
  const store = vi.spyOn(memory, 'store').mockReturnValue(new Promise(() => undefined))

  for (let attempt = 0; attempt < 3; attempt++) {
    const storing = storage.store('a.jpg', '/tmp/a.jpg')

    storing.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(DEADLINE_MS)
    await expect(storing).rejects.toThrow(UnavailableException)
  }

  expect(store).toHaveBeenCalledOnce()
  expect(stuck.count).toBe(1)
})
