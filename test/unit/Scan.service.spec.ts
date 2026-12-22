import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import VideoStatus from '#src/modules/catalog/constants/VideoStatus.enum.constant'
import VideoRepository from '#src/modules/catalog/Video.repository'
import { videos } from '#src/modules/catalog/Catalog.schema'
import ScanService from '#src/modules/scanner/Scan.service'
import VideoScanner from '#src/modules/scanner/Video.scanner'
import type { TestDatabase } from '#test/fakes/createTestDatabase'
import { createTestDatabase } from '#test/fakes/createTestDatabase'
import MemoryFileSystem from '#test/fakes/Memory.file-system'
import MemoryStorage from '#test/fakes/Memory.storage'
import RecordingProducer from '#test/fakes/Recording.producer'
import { silentLogger } from '#test/fakes/silentLogger'

describe('ScanService', () => {
  let connection: TestDatabase
  let repository: VideoRepository
  let fileSystem: MemoryFileSystem
  let producer: RecordingProducer
  let storage: MemoryStorage

  beforeAll(async () => {
    connection = await createTestDatabase()
    repository = new VideoRepository(connection.database)
  })

  beforeEach(async () => {
    await connection.clear()
    fileSystem = new MemoryFileSystem()
    producer = new RecordingProducer()
    storage = new MemoryStorage()
  })

  afterAll(async () => {
    await connection.close()
  })

  const scan = async ({ settleMs = 0, verify = false, signal = new AbortController().signal } = {}) => {
    const service = new ScanService(
      {
        scanner: new VideoScanner(fileSystem, { extensions: ['mp4'], excludedPaths: [], settleMs }),
        videos: repository,
        producer,
        storage,
        logger: silentLogger,
      },
      { batchSize: 500, maxWaiting: 10_000, pollMs: 5 },
    )

    return await service.scan({ sourceDir: '/videos', verify, signal })
  }

  const setStatus = async (status: VideoStatus) => {
    await connection.database.update(videos).set({ status, thumbnailKey: status === VideoStatus.DONE ? 'key' : null })
  }

  const listMissing = async () => {
    const records = await connection.database.select().from(videos)

    return records.filter(({ missingSince }) => missingSince).map(({ path }) => path)
  }

  it('queues new videos', async () => {
    fileSystem.addFile('/videos/a.mp4', { size: 5, modifiedAt: 7 })
    fileSystem.addFile('/videos/trips/b.mp4')

    expect(await scan()).toEqual({ found: 2, queued: 2, missing: 0, unreadablePaths: [] })
    expect(producer.queuedPaths).toEqual(['a.mp4', 'trips/b.mp4'])
    expect(producer.batches.flat()).toContainEqual({
      videoId: expect.any(Number) as number,
      path: 'a.mp4',
      size: 5,
      modifiedAt: 7,
    })
  })

  it('queues pending videos again on every scan', async () => {
    fileSystem.addFile('/videos/a.mp4')

    await scan()
    await scan()

    expect(producer.queuedPaths).toEqual(['a.mp4', 'a.mp4'])
  })

  it.each([VideoStatus.DONE, VideoStatus.FAILED])('queues a %s video only after it changes', async status => {
    fileSystem.addFile('/videos/a.mp4')
    await scan()
    await setStatus(status)
    producer.batches = []

    expect(await scan()).toMatchObject({ found: 1, queued: 0 })
    expect(producer.batches).toEqual([])

    fileSystem.addFile('/videos/a.mp4', { size: 101 })
    expect(await scan()).toMatchObject({ found: 1, queued: 1 })
  })

  it('works in batches of 500', async () => {
    for (let index = 0; index < 1_201; index++) fileSystem.addFile(`/videos/${index}.mp4`)

    await scan()

    expect(producer.batches.map(({ length }) => length)).toEqual([500, 500, 201])
  })

  it('waits while too many jobs are waiting', async () => {
    fileSystem.addFile('/videos/a.mp4')
    producer.waiting = 10_001

    const scanning = scan()

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(producer.batches).toEqual([])

    producer.waiting = 10_000
    await scanning
    expect(producer.queuedPaths).toEqual(['a.mp4'])
  })

  it('stops promptly when aborted during that wait', async () => {
    const controller = new AbortController()

    fileSystem.addFile('/videos/a.mp4')
    producer.waiting = 10_001

    const scanning = scan({ signal: controller.signal })

    setTimeout(() => {
      controller.abort()
    }, 20)

    await expect(scanning).rejects.toThrow()
    expect(producer.batches).toEqual([])
  })

  it('marks videos missing after a complete scan', async () => {
    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/b.mp4')
    await scan()

    fileSystem.removeFile('/videos/b.mp4')

    expect(await scan()).toMatchObject({ found: 1, missing: 1 })
    expect(await listMissing()).toEqual(['b.mp4'])
  })

  it('remembers what it has seen across batches', async () => {
    for (let index = 0; index < 1_201; index++) fileSystem.addFile(`/videos/${index}.mp4`)

    await scan()
    await setStatus(VideoStatus.DONE)

    expect(await scan()).toEqual({ found: 1_201, queued: 0, missing: 0, unreadablePaths: [] })

    fileSystem.removeFile('/videos/0.mp4')

    expect(await scan()).toMatchObject({ found: 1_200, missing: 1 })
    expect(await listMissing()).toEqual(['0.mp4'])
  })

  it('marks nothing missing when aborted or when the source is unreadable', async () => {
    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/b.mp4')
    await scan()

    fileSystem.removeFile('/videos/b.mp4')

    await expect(scan({ signal: AbortSignal.abort() })).rejects.toThrow()
    fileSystem.failOn('/videos', new Error('input/output error'))
    await expect(scan()).rejects.toThrow('Cannot read the source folder')

    expect(await listMissing()).toEqual([])
  })

  it('reports unreadable folders and marks nothing beneath them missing', async () => {
    fileSystem.addFile('/videos/trips/a.mp4')
    fileSystem.addFile('/videos/b.mp4')
    await scan()

    fileSystem.failOn('/videos/trips', new Error('permission denied'))

    expect(await scan()).toMatchObject({ found: 1, missing: 0, unreadablePaths: ['trips'] })
    expect(await listMissing()).toEqual([])
  })

  it('leaves settling videos for a later scan without marking them missing', async () => {
    fileSystem.addFile('/videos/a.mp4')
    await scan()
    await setStatus(VideoStatus.DONE)
    producer.batches = []

    fileSystem.addFile('/videos/a.mp4', { size: 50, modifiedAt: Date.now() })
    fileSystem.addFile('/videos/new.mp4', { size: 50, modifiedAt: Date.now() })

    expect(await scan({ settleMs: 10_000 })).toMatchObject({ found: 2, queued: 0, missing: 0 })
    expect(await listMissing()).toEqual([])
    expect(await connection.database.select().from(videos)).toMatchObject([{ path: 'a.mp4', size: 100 }])
  })

  it('checks stored thumbnails only when asked to verify', async () => {
    fileSystem.addFile('/videos/a.mp4')
    fileSystem.addFile('/videos/b.mp4')
    await scan()
    await connection.database
      .update(videos)
      .set({ status: VideoStatus.DONE, thumbnailKey: sql`${videos.path} || '.jpg'` })
    storage.files.set('a.mp4.jpg', Buffer.from('image'))
    producer.batches = []

    await scan()
    expect(producer.queuedPaths).toEqual([])

    await scan({ verify: true })
    expect(producer.queuedPaths).toEqual(['b.mp4'])
  })
})
