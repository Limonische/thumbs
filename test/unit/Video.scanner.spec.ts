import { beforeEach, describe, expect, it, vi } from 'vitest'

import SourceUnreadableException from '#src/modules/file-system/exceptions/SourceUnreadable.exception'
import VideoScanner from '#src/modules/scanner/Video.scanner'
import MemoryFileSystem from '#test/fakes/Memory.file-system'

describe('VideoScanner', () => {
  let fileSystem: MemoryFileSystem

  beforeEach(() => {
    fileSystem = new MemoryFileSystem()
  })

  const createScanner = (options: { excludedPaths?: string[]; settleMs?: number } = {}) =>
    new VideoScanner(fileSystem, { extensions: ['mp4', 'mov', 'mkv'], excludedPaths: [], settleMs: 0, ...options })

  const collect = async (scanner: VideoScanner, onUnreadable: (path: string, error: unknown) => void = vi.fn()) =>
    await Array.fromAsync(scanner.walk('/videos', onUnreadable))

  const collectPaths = async (...parameters: Parameters<typeof collect>) =>
    (await collect(...parameters)).map(({ path }) => path).sort()

  it('finds videos in every folder, whatever the case of the extension', async () => {
    fileSystem.addFile('/videos/a.mp4', { size: 5, modifiedAt: 7 })
    fileSystem.addFile('/videos/B.MOV')
    fileSystem.addFile('/videos/trips/c.mkv')
    fileSystem.addFile('/videos/notes.txt')
    fileSystem.addFile('/videos/mp4')

    expect(await collectPaths(createScanner())).toEqual(['B.MOV', 'a.mp4', 'trips/c.mkv'])
    expect(await collect(createScanner())).toContainEqual({ path: 'a.mp4', size: 5, modifiedAt: 7, isSettling: false })
  })

  it('skips the companion files that macOS leaves on external drives', async () => {
    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/._a.mp4')
    fileSystem.addFile('/videos/.hidden.mp4')

    expect(await collectPaths(createScanner())).toEqual(['.hidden.mp4', 'a.mp4'])
  })

  it('does not follow symlinks', async () => {
    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addSymlink('/videos/loop')
    fileSystem.addSymlink('/videos/link.mp4')

    expect(await collectPaths(createScanner())).toEqual(['a.mp4'])
    expect(fileSystem.listedPaths).toEqual(['/videos'])
  })

  it('does not enter excluded folders', async () => {
    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/thumbnails/b.mp4')

    expect(await collectPaths(createScanner({ excludedPaths: ['/videos/thumbnails'] }))).toEqual(['a.mp4'])
  })

  it('reports an unreadable folder and continues with its siblings', async () => {
    const error = new Error('permission denied')
    const onUnreadable = vi.fn()

    fileSystem.addFile('/videos/trips/a.mp4')
    fileSystem.addFile('/videos/work/b.mp4')
    fileSystem.failOn('/videos/trips', error)

    expect(await collectPaths(createScanner(), onUnreadable)).toEqual(['work/b.mp4'])
    expect(onUnreadable.mock.calls).toEqual([['trips', error]])
  })

  it('reports a file whose information cannot be read', async () => {
    const error = new Error('input/output error')
    const onUnreadable = vi.fn()

    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/b.mp4')
    fileSystem.failOn('/videos/a.mp4', error)

    expect(await collectPaths(createScanner(), onUnreadable)).toEqual(['b.mp4'])
    expect(onUnreadable.mock.calls).toEqual([['a.mp4', error]])
  })

  it('fails when the source folder is unreadable', async () => {
    const error = new Error('no such file or directory')

    fileSystem.failOn('/videos', error)

    await expect(collect(createScanner())).rejects.toThrow(SourceUnreadableException)
    await expect(collect(createScanner())).rejects.toMatchObject({ cause: error })
  })

  it('marks recently modified files as settling', async () => {
    fileSystem.addFile('/videos/fresh.mp4', { modifiedAt: Date.now() - 5_000 })
    fileSystem.addFile('/videos/settled.mp4', { modifiedAt: Date.now() - 11_000 })

    const videos = await collect(createScanner({ settleMs: 10_000 }))

    expect(videos.map(({ path, isSettling }) => [path, isSettling])).toEqual([
      ['fresh.mp4', true],
      ['settled.mp4', false],
    ])
  })

  it('does not wait for files dated in the future', async () => {
    fileSystem.addFile('/videos/future.mp4', { modifiedAt: Date.now() + 60_000 })

    expect(await collect(createScanner({ settleMs: 10_000 }))).toMatchObject([{ isSettling: false }])
    expect(await collect(createScanner({ settleMs: 0 }))).toMatchObject([{ isSettling: false }])
  })

  it('lists a folder only once the previous one is finished', async () => {
    fileSystem.addFile('/videos/a/1.mp4')
    fileSystem.addFile('/videos/a/2.mp4')
    fileSystem.addFile('/videos/b/3.mp4')

    const videos = createScanner().walk('/videos', vi.fn())

    await videos.next()
    await videos.next()
    expect(fileSystem.listedPaths).toEqual(['/videos', '/videos/a'])

    await videos.next()
    expect(fileSystem.listedPaths).toEqual(['/videos', '/videos/a', '/videos/b'])
  })
})
