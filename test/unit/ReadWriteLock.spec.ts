import { describe, expect, it, vi } from 'vitest'

import InterruptedException from '#src/shared/exceptions/InterruptedException'
import ReadWriteLock from '#src/shared/resilience/ReadWriteLock'

const flush = () => new Promise(resolve => setImmediate(resolve))
const { signal } = new AbortController()

const createTask = () => {
  const { promise, resolve } = Promise.withResolvers<undefined>()

  return {
    run: vi.fn(() => promise),
    finish: () => {
      resolve(undefined)
    },
  }
}

describe('ReadWriteLock', () => {
  it('lets shared tasks overlap', async () => {
    const lock = new ReadWriteLock()
    const [first, second] = [createTask(), createTask()]

    void lock.runShared(first.run, signal)
    void lock.runShared(second.run, signal)
    await flush()

    expect(first.run).toHaveBeenCalled()
    expect(second.run).toHaveBeenCalled()
  })

  it('runs an exclusive task alone and holds back later tasks', async () => {
    const lock = new ReadWriteLock()
    const [earlier, exclusive, later] = [createTask(), createTask(), createTask()]

    void lock.runShared(earlier.run, signal)
    void lock.runExclusive(exclusive.run, signal)
    void lock.runShared(later.run, signal)
    await flush()
    expect(exclusive.run).not.toHaveBeenCalled()
    expect(later.run).not.toHaveBeenCalled()

    earlier.finish()
    await flush()
    expect(exclusive.run).toHaveBeenCalled()
    expect(later.run).not.toHaveBeenCalled()

    exclusive.finish()
    await flush()
    expect(later.run).toHaveBeenCalled()
  })

  it('runs exclusive tasks one after another', async () => {
    const lock = new ReadWriteLock()
    const [first, second] = [createTask(), createTask()]

    void lock.runExclusive(first.run, signal)
    void lock.runExclusive(second.run, signal)
    await flush()
    expect(second.run).not.toHaveBeenCalled()

    first.finish()
    await flush()
    expect(second.run).toHaveBeenCalled()
  })

  it('releases the lock when a task fails and passes on the error', async () => {
    const lock = new ReadWriteLock()

    await expect(lock.runExclusive(() => Promise.reject(new Error('broken')), signal)).rejects.toThrow('broken')
    await expect(lock.runShared(() => Promise.resolve('done'), signal)).resolves.toBe('done')
  })

  it('gives up its place when interrupted while waiting', async () => {
    const lock = new ReadWriteLock()
    const controller = new AbortController()
    const [earlier, exclusive, later] = [createTask(), createTask(), createTask()]

    void lock.runShared(earlier.run, signal)

    const waiting = lock.runExclusive(exclusive.run, controller.signal)

    void lock.runShared(later.run, signal)
    controller.abort(new InterruptedException())

    await expect(waiting).rejects.toThrow(InterruptedException)
    await flush()
    expect(exclusive.run).not.toHaveBeenCalled()
    expect(later.run).toHaveBeenCalled()
  })
})
