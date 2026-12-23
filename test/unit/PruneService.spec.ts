import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import PruneService from '#src/features/prune/PruneService'
import { videos } from '#src/infrastructure/database/schema'
import VideoRepository from '#src/infrastructure/database/VideoRepository'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import SourceFolder from '#src/infrastructure/filesystem/SourceFolder'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import type { TestDatabase } from '#test/helpers/createTestDatabase'
import { createTestDatabase } from '#test/helpers/createTestDatabase'
import MemoryFileSystem from '#test/helpers/MemoryFileSystem'
import MemoryStorage from '#test/helpers/MemoryStorage'
import { silentLogger } from '#test/helpers/silentLogger'

describe('PruneService', () => {
  let connection: TestDatabase
  let videoRepository: VideoRepository
  let fileSystem: MemoryFileSystem
  let storage: MemoryStorage

  beforeAll(async () => {
    connection = await createTestDatabase()
    videoRepository = new VideoRepository(connection.database)
  })

  beforeEach(async () => {
    await connection.clear()
    fileSystem = new MemoryFileSystem()
    storage = new MemoryStorage()
    fileSystem.addFile('/videos/present.mp4')
  })

  afterAll(async () => {
    await connection.close()
  })

  const addVideos = async (count: number, daysMissing: number | null, prefix = 'gone', location = 'memory') => {
    const paths = Array.from({ length: count }, (_, index) => `${prefix}/${index}.mp4`)

    await connection.database.insert(videos).values(
      paths.map(path => ({
        path,
        size: 100,
        modifiedAt: 1_000,
        status: VideoStatus.DONE,
        thumbnailWidths: [320, 640],
        thumbnailKeys: [`${path}.320.jpg`, `${path}.640.jpg`],
        thumbnailLocation: location,
        missingSince: daysMissing === null ? null : sql`now() - make_interval(days => ${daysMissing})`,
      })),
    )

    for (const path of paths) {
      storage.files.set(`${path}.320.jpg`, Buffer.from('image'))
      storage.files.set(`${path}.640.jpg`, Buffer.from('image'))
    }
  }

  const listVideos = async () =>
    (await connection.database.select().from(videos).orderBy(videos.path)).map(({ path }) => path)

  const prune = ({ apply = true, force = false, signal = new AbortController().signal } = {}) =>
    new PruneService({
      videos: videoRepository,
      storage,
      fileSystem,
      sourceFolder: new SourceFolder(fileSystem, '/videos'),
      logger: silentLogger,
    }).prune({ sourceDir: '/videos', widths: [320, 640], apply, force, signal })

  it('only lists removable videos unless told to apply', async () => {
    await addVideos(2, 8)

    expect(await prune({ apply: false })).toMatchObject({ removable: ['gone/0.mp4', 'gone/1.mp4'], removed: 0 })
    expect(await listVideos()).toHaveLength(2)
    expect(storage.files.size).toBe(4)
  })

  it('removes videos missing for more than 7 days from storage and database', async () => {
    await addVideos(1, 8, 'old')
    await addVideos(1, 6, 'recent')

    expect(await prune()).toMatchObject({ removable: ['old/0.mp4'], removed: 1, failed: 0 })
    expect(await listVideos()).toEqual(['recent/0.mp4'])
    expect([...storage.files.keys()]).toEqual(['recent/0.mp4.320.jpg', 'recent/0.mp4.640.jpg'])
  })

  it('also removes images of widths that are no longer used, or that a crash left behind', async () => {
    await addVideos(2, 8)
    await connection.database
      .update(videos)
      .set({ thumbnailKeys: ['gone/0.mp4.1920.jpg'] })
      .where(eq(videos.path, 'gone/0.mp4'))
    storage.files.set('gone/0.mp4.1920.jpg', Buffer.from('image'))
    await connection.database.update(videos).set({ thumbnailKeys: [] }).where(eq(videos.path, 'gone/1.mp4'))

    expect(await prune()).toMatchObject({ removed: 2 })
    expect([...storage.files.keys()]).toEqual([])
  })

  it.each([
    { missing: 11, total: 100, isBlocked: true },
    { missing: 11, total: 110, isBlocked: false },
    { missing: 5, total: 20, isBlocked: false },
  ])('with $missing of $total missing, isBlocked is $isBlocked', async ({ missing, total, isBlocked }) => {
    await addVideos(missing, 8)
    await addVideos(total - missing, null, 'present')

    expect(await prune()).toMatchObject({ isBlocked, missing, total, removed: isBlocked ? 0 : missing })
    expect(await listVideos()).toHaveLength(isBlocked ? total : total - missing)
  })

  it('removes them anyway when forced', async () => {
    await addVideos(11, 8)

    expect(await prune({ force: true })).toMatchObject({ isBlocked: false, removed: 11 })
  })

  it('counts every missing video towards the limit, not only those old enough to remove', async () => {
    await addVideos(1, 8, 'old')
    await addVideos(10, 1, 'recent')

    expect(await prune()).toMatchObject({ isBlocked: true, removable: ['old/0.mp4'], removed: 0 })
  })

  it.each<[string, () => void]>([
    [
      'empty',
      () => {
        fileSystem.disconnect()
      },
    ],
    [
      'unreadable',
      () => {
        fileSystem.failOn('/videos', new Error('input/output error'))
      },
    ],
  ])('always stops when the source folder is %s, even when forced', async (_, breakSource) => {
    await addVideos(1, 8)
    breakSource()

    await expect(prune({ force: true })).rejects.toThrow(UnavailableException)
    await expect(prune({ apply: false })).rejects.toThrow(UnavailableException)
    expect(await listVideos()).toHaveLength(1)
    expect(storage.files.size).toBe(2)
  })

  it('stops when the source folder disconnects halfway', async () => {
    await addVideos(3, 8)
    vi.spyOn(storage, 'delete').mockImplementationOnce(() => {
      fileSystem.disconnect()

      return Promise.resolve()
    })

    await expect(prune()).rejects.toThrow(UnavailableException)
    expect(await listVideos()).toEqual(['gone/1.mp4', 'gone/2.mp4'])
  })

  it('keeps and unmarks a file that is back at the last check', async () => {
    await addVideos(1, 8)
    fileSystem.addFile('/videos/gone/0.mp4')

    expect(await prune()).toMatchObject({ removed: 0 })
    expect(await videoRepository.countMissing()).toEqual({ missing: 0, total: 1 })
    expect(storage.files.size).toBe(2)
  })

  it('keeps a file that cannot be checked, and continues with the others', async () => {
    await addVideos(2, 8)
    fileSystem.failOn('/videos/gone/0.mp4', new Error('permission denied'))

    expect(await prune()).toMatchObject({ removed: 1, failed: 1 })
    expect(await listVideos()).toEqual(['gone/0.mp4'])
  })

  it('creates the thumbnail again when a scan finds the file during the removal', async () => {
    await addVideos(1, 8)
    vi.spyOn(storage, 'delete').mockImplementationOnce(async () => {
      await videoRepository.clearMissingByPath(['gone/0.mp4'])
    })

    expect(await prune()).toMatchObject({ removed: 0 })

    const [video] = await connection.database.select().from(videos).where(eq(videos.path, 'gone/0.mp4'))

    expect(video).toMatchObject({ status: VideoStatus.PENDING, missingSince: null })
  })

  it('keeps the row when storage fails, and finishes on the next run', async () => {
    await addVideos(2, 8)
    vi.spyOn(storage, 'delete').mockRejectedValueOnce(new UnavailableException('no S3'))

    await expect(prune()).rejects.toThrow('no S3')
    expect(await listVideos()).toHaveLength(2)

    expect(await prune()).toMatchObject({ removed: 2 })
    expect(await listVideos()).toEqual([])
  })

  it.each([true, false])('keeps a video whose thumbnail is stored elsewhere (apply: %s)', async apply => {
    await addVideos(2, 8, 'elsewhere', '/other/thumbnails')
    storage.files.clear()
    await addVideos(1, 8, 'here')

    expect(await prune({ apply })).toMatchObject({
      removable: ['here/0.mp4'],
      removed: apply ? 1 : 0,
      storedElsewhere: ['/other/thumbnails', '/other/thumbnails'],
    })
    expect(await listVideos()).toEqual(['elsewhere/0.mp4', 'elsewhere/1.mp4', ...(apply ? [] : ['here/0.mp4'])])
  })

  it('removes a thumbnail that was moved here from another place', async () => {
    await addVideos(1, 8, 'moved', '/other/thumbnails')

    expect(await prune()).toMatchObject({ removed: 1, storedElsewhere: [] })
    expect(await listVideos()).toEqual([])
    expect(storage.files.size).toBe(0)
  })

  it('removes a video whose thumbnail is already gone from this storage', async () => {
    await addVideos(1, 8)
    storage.files.clear()

    expect(await prune()).toMatchObject({ removed: 1, storedElsewhere: [] })
    expect(await listVideos()).toEqual([])
  })

  it('stops between two videos when interrupted', async () => {
    const controller = new AbortController()

    await addVideos(2, 8)
    vi.spyOn(storage, 'delete').mockImplementationOnce(() => {
      controller.abort(new Error('stopped'))

      return Promise.resolve()
    })

    await expect(prune({ signal: controller.signal })).rejects.toThrow('stopped')
    expect(await listVideos()).toEqual(['gone/1.mp4'])
  })
})
