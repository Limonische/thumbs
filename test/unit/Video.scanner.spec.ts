import { beforeEach, describe, expect, it, vi } from 'vitest'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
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

  const collect = async (
    scanner: VideoScanner,
    onUnreadable: (path: string, error: unknown) => void = vi.fn(),
    signal = new AbortController().signal,
  ) => await Array.fromAsync(scanner.walk('/videos', { onUnreadable, signal }))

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

  it('reports a video whose name is not valid UTF-8', async () => {
    const onUnreadable = vi.fn()

    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/caf\uFFFD.mp4')
    vi.spyOn(fileSystem, 'getFileInfo').mockImplementation(path =>
      Promise.resolve(path.endsWith('a.mp4') ? { path, size: 100, modifiedAt: 1_000, isDirectory: false } : null),
    )

    expect(await collectPaths(createScanner(), onUnreadable)).toEqual(['a.mp4'])
    expect(onUnreadable).toHaveBeenCalledExactlyOnceWith(
      'caf\uFFFD.mp4',
      expect.objectContaining({ message: 'The file name is not valid UTF-8' }),
    )
  })

  it('does not report a file that disappears during the scan', async () => {
    const onUnreadable = vi.fn()

    fileSystem.addFile('/videos/a.mp4')
    vi.spyOn(fileSystem, 'getFileInfo').mockResolvedValue(null)

    expect(await collectPaths(createScanner(), onUnreadable)).toEqual([])
    expect(onUnreadable).not.toHaveBeenCalled()
  })

  it('stops between two folders when interrupted, even if there are no videos', async () => {
    const controller = new AbortController()
    const onUnreadable = vi.fn()

    fileSystem.addFile('/videos/a/notes.txt')
    fileSystem.addFile('/videos/b/notes.txt')
    vi.spyOn(fileSystem, 'listDirectory').mockImplementationOnce(async function* () {
      await Promise.resolve()
      yield { name: 'a', path: '/videos/a', kind: 'directory' }
      controller.abort(new InterruptedException())
      yield { name: 'b', path: '/videos/b', kind: 'directory' }
    })

    await expect(collect(createScanner(), onUnreadable, controller.signal)).rejects.toThrow(InterruptedException)
    expect(fileSystem.listedPaths).toEqual([])
    expect(onUnreadable).not.toHaveBeenCalled()
  })

  it('stops between two empty folders when interrupted', async () => {
    const controller = new AbortController()
    const listedPaths: string[] = []

    vi.spyOn(fileSystem, 'listDirectory').mockImplementation(async function* (path) {
      await Promise.resolve()
      listedPaths.push(path)

      if (path === '/videos/a') controller.abort(new InterruptedException())

      if (path !== '/videos') return

      yield { name: 'a', path: '/videos/a', kind: 'directory' }
      yield { name: 'b', path: '/videos/b', kind: 'directory' }
    })

    await expect(collect(createScanner(), vi.fn(), controller.signal)).rejects.toThrow(InterruptedException)
    expect(listedPaths).toEqual(['/videos', '/videos/a'])
  })

  it('does not blame a folder that fails after the interruption', async () => {
    const controller = new AbortController()
    const onUnreadable = vi.fn()

    fileSystem.addFile('/videos/a/1.mp4')
    vi.spyOn(fileSystem, 'listDirectory').mockImplementationOnce(async function* () {
      await Promise.resolve()
      controller.abort(new InterruptedException())
      yield* []
      throw new Error('input/output error')
    })

    await expect(collect(createScanner(), onUnreadable, controller.signal)).rejects.toThrow(InterruptedException)
    expect(onUnreadable).not.toHaveBeenCalled()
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

  describe('when reading several files at once', () => {
    const PARALLEL_READS = 16

    const addFiles = (count: number, createPath: (index: number) => string) => {
      for (let index = 0; index < count; index++) fileSystem.addFile(createPath(index))
    }

    const holdReads = () => {
      const releases: (() => void)[] = []
      const getFileInfo = fileSystem.getFileInfo.bind(fileSystem)

      vi.spyOn(fileSystem, 'getFileInfo').mockImplementation(async path => {
        await new Promise<void>(resolve => releases.push(resolve))

        return await getFileInfo(path)
      })

      return releases
    }

    const flush = () => new Promise(resolve => setImmediate(resolve))

    it.each([
      ['one folder', (index: number) => `/videos/${index}.mp4`],
      ['one folder per video', (index: number) => `/videos/${index}/video.mp4`],
    ])('reads up to 16 files of %s at the same time', async (_, createPath) => {
      addFiles(40, createPath)

      const releases = holdReads()
      const collecting = collect(createScanner())
      let mostAtOnce = 0

      for (let finished = 0; finished < 40;) {
        await flush()
        mostAtOnce = Math.max(mostAtOnce, releases.length)
        finished += releases.length

        for (const release of releases.splice(0)) release()
      }

      expect(await collecting).toHaveLength(40)
      expect(mostAtOnce).toBe(PARALLEL_READS)
    })

    it('does not read ahead further than that', async () => {
      addFiles(40, index => `/videos/a/${index}.mp4`)
      fileSystem.addFile('/videos/b/last.mp4')

      const getFileInfo = vi.spyOn(fileSystem, 'getFileInfo')
      const videos = createScanner().walk('/videos', { onUnreadable: vi.fn(), signal: new AbortController().signal })

      await videos.next()

      expect(getFileInfo).toHaveBeenCalledTimes(PARALLEL_READS)
      expect(fileSystem.listedPaths).toEqual(['/videos', '/videos/a'])
    })

    it('still returns files that were found before their folder failed', async () => {
      const onUnreadable = vi.fn()

      fileSystem.addFile('/videos/trips/a.mp4')
      vi.spyOn(fileSystem, 'listDirectory').mockImplementation(async function* (path) {
        await Promise.resolve()

        if (path === '/videos') {
          yield { name: 'trips', path: '/videos/trips', kind: 'directory' }

          return
        }

        yield { name: 'a.mp4', path: '/videos/trips/a.mp4', kind: 'file' }
        throw new Error('input/output error')
      })

      expect(await collectPaths(createScanner(), onUnreadable)).toEqual(['trips/a.mp4'])
      expect(onUnreadable).toHaveBeenCalledExactlyOnceWith('trips', expect.any(Error))
    })

    it('judges the age of a file when it is read, not when it is used', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })

      try {
        fileSystem.addFile('/videos/a.mp4', { modifiedAt: Date.now() - 60_000 })
        fileSystem.addFile('/videos/copying.mp4', { modifiedAt: Date.now() })

        const videos = createScanner({ settleMs: 10_000 }).walk('/videos', {
          onUnreadable: vi.fn(),
          signal: new AbortController().signal,
        })

        await videos.next()
        vi.advanceTimersByTime(60_000)

        expect((await videos.next()).value).toMatchObject({ path: 'copying.mp4', isSettling: true })
      } finally {
        vi.useRealTimers()
      }
    })

    it('stops when interrupted while files are still being read', async () => {
      const controller = new AbortController()

      addFiles(3, index => `/videos/${index}.mp4`)

      const releases = holdReads()
      const collecting = collect(createScanner(), vi.fn(), controller.signal)

      await flush()
      controller.abort(new InterruptedException())
      for (const release of releases) release()

      await expect(collecting).rejects.toThrow(InterruptedException)
    })
  })
})
