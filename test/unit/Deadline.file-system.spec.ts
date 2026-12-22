import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import type { DirectoryEntry } from '#src/modules/file-system/types/DirectoryEntry.type'
import type { FileInfo } from '#src/modules/file-system/types/FileInfo.type'
import MemoryFileSystem from '#test/fakes/Memory.file-system'

const DEADLINE_MS = 30_000

describe('DeadlineFileSystem', () => {
  let stuck: StuckOperationsTracker

  beforeEach(() => {
    vi.useFakeTimers()
    stuck = new StuckOperationsTracker(4)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('passes results and errors through', async () => {
    const memory = new MemoryFileSystem()
    const fileSystem = new DeadlineFileSystem(memory, stuck, DEADLINE_MS)

    memory.addFile('/videos/a.mp4')
    memory.addFile('/videos/b.mp4')
    memory.failOn('/broken', new Error('input/output error'))

    expect(await Array.fromAsync(fileSystem.listDirectory('/videos'))).toHaveLength(2)
    expect(await fileSystem.getFileInfo('/videos/a.mp4')).toMatchObject({ size: 100 })
    await expect(fileSystem.getFileInfo('/broken')).rejects.toThrow('input/output error')
    await expect(Array.fromAsync(fileSystem.listDirectory('/broken'))).rejects.toThrow('input/output error')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fails a read that never returns and counts it as stuck until it does', async () => {
    const pending = Promise.withResolvers<FileInfo | null>()
    const memory = new MemoryFileSystem()

    vi.spyOn(memory, 'getFileInfo').mockReturnValue(pending.promise)

    const reading = new DeadlineFileSystem(memory, stuck, DEADLINE_MS).getFileInfo('/videos/a.mp4')

    reading.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(DEADLINE_MS)

    await expect(reading).rejects.toThrow('/videos/a.mp4 did not respond within 30 seconds')
    expect(stuck.count).toBe(1)

    pending.resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(stuck.count).toBe(0)
  })

  it('fails a listing that never returns', async () => {
    const memory = new MemoryFileSystem()

    vi.spyOn(memory, 'listDirectory').mockImplementation(async function* (): AsyncGenerator<DirectoryEntry> {
      yield { name: 'a.mp4', path: '/videos/a.mp4', kind: 'file' }
      await new Promise(() => undefined)
    })

    const listing = Array.fromAsync(new DeadlineFileSystem(memory, stuck, DEADLINE_MS).listDirectory('/videos'))

    listing.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(DEADLINE_MS)

    await expect(listing).rejects.toThrow('/videos did not respond within 30 seconds')
    expect(stuck.count).toBe(1)
  })

  it('counts a frozen folder once, however often it is scanned', async () => {
    const memory = new MemoryFileSystem()
    const fileSystem = new DeadlineFileSystem(memory, stuck, DEADLINE_MS)

    memory.addFile('/videos/a.mp4')
    memory.freeze('/videos/trips')

    for (let scan = 0; scan < 5; scan++) {
      const listing = Array.fromAsync(fileSystem.listDirectory('/videos/trips'))

      listing.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(DEADLINE_MS)
      await expect(listing).rejects.toThrow('/videos/trips')
    }

    expect(stuck.count).toBe(1)
    expect(await Array.fromAsync(fileSystem.listDirectory('/videos'))).toHaveLength(1)
  })
})
