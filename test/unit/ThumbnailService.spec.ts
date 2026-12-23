import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import ThumbnailGenerator from '#src/features/thumbnail/ThumbnailGenerator'
import ThumbnailService from '#src/features/thumbnail/ThumbnailService'
import AttemptRepository from '#src/infrastructure/database/AttemptRepository'
import AttemptResult from '#src/infrastructure/database/AttemptResult'
import { attempts, videos } from '#src/infrastructure/database/schema'
import VideoRepository from '#src/infrastructure/database/VideoRepository'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import SourceFolder from '#src/infrastructure/filesystem/SourceFolder'
import type ProcessingObserverInterface from '#src/infrastructure/metrics/ProcessingObserverInterface'
import type { AttemptContext } from '#src/infrastructure/queue/JobConsumerInterface'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import PermanentException from '#src/shared/exceptions/PermanentException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import CrashGuard from '#src/shared/resilience/CrashGuard'
import OutageGuard from '#src/shared/resilience/OutageGuard'
import OutageTimeoutException from '#src/shared/resilience/OutageTimeoutException'
import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
import { createJob } from '#test/helpers/createJob'
import type { TestDatabase } from '#test/helpers/createTestDatabase'
import { createTestDatabase } from '#test/helpers/createTestDatabase'
import { failWith, FakeProcessStarter, succeed } from '#test/helpers/FakeThumbnailProcess'
import MemoryFileSystem from '#test/helpers/MemoryFileSystem'
import MemoryStorage from '#test/helpers/MemoryStorage'
import { silentLogger } from '#test/helpers/silentLogger'

const createContext = (context: Partial<AttemptContext> = {}): AttemptContext => ({
  attempt: 1,
  isLastAttempt: false,
  signal: new AbortController().signal,
  ...context,
})

describe('ThumbnailService', () => {
  let connection: TestDatabase
  let videoRepository: VideoRepository
  let attemptRepository: AttemptRepository
  let fileSystem: MemoryFileSystem
  let storage: MemoryStorage
  let starter: FakeProcessStarter
  let stuck: StuckOperationsTracker
  let observer: ProcessingObserverInterface

  beforeAll(async () => {
    connection = await createTestDatabase()
    videoRepository = new VideoRepository(connection.database)
    attemptRepository = new AttemptRepository(connection.database)
  })

  beforeEach(async () => {
    await connection.clear()
    fileSystem = new MemoryFileSystem()
    storage = new MemoryStorage()
    starter = new FakeProcessStarter()
    stuck = new StuckOperationsTracker(4)
    observer = { jobStarted: vi.fn(), jobFinished: vi.fn() }
  })

  afterAll(async () => {
    await connection.close()
  })

  const createService = ({ maxWaitMs = Infinity, timeoutMs = 1_000 } = {}) =>
    new ThumbnailService({
      sourceFolder: new SourceFolder(fileSystem, '/videos'),
      generator: new ThumbnailGenerator(starter.start, stuck, { timeoutMs, killGraceMs: 100 }),
      storage,
      videos: videoRepository,
      attempts: attemptRepository,
      crashes: new CrashGuard(),
      stuck,
      outages: new OutageGuard({ maxWaitMs, initialDelayMs: 5, maxDelayMs: 5, interruptGraceMs: 20 }, silentLogger),
      observer,
      logger: silentLogger,
    })

  const addVideo = async (path = 'trips/a.mp4') => {
    fileSystem.addFile(`/videos/${path}`)

    const [video] = await videoRepository.record([{ path, size: 100, modifiedAt: 1_000 }])

    if (!video) throw new Error('The video was not recorded')

    return createJob(video)
  }

  const crashWorker = async (job: ThumbnailJob, times: number) => {
    for (let count = 0; count < times; count++) await attemptRepository.start(job)
  }

  const findVideo = async (path = 'trips/a.mp4') =>
    (await connection.database.select().from(videos).where(eq(videos.path, path)))[0]
  const listStored = () => Object.fromEntries([...storage.files].map(([key, content]) => [key, content.toString()]))
  const listResults = async () =>
    (await connection.database.select().from(attempts).orderBy(attempts.id)).map(({ result }) => result)

  it('stores a thumbnail in every width and marks the video done', async () => {
    const job = await addVideo()

    await createService().process(job, createContext())

    expect(starter.videoPaths).toEqual(['/videos/trips/a.mp4'])
    expect(listStored()).toEqual({ 'trips/a.mp4.320.jpg': 'image 320', 'trips/a.mp4.640.jpg': 'image 640' })
    expect(await findVideo()).toMatchObject({
      status: VideoStatus.DONE,
      thumbnailWidths: [320, 640],
      thumbnailKeys: ['trips/a.mp4.320.jpg', 'trips/a.mp4.640.jpg'],
      thumbnailLocation: 'memory',
    })
    expect(await listResults()).toEqual([AttemptResult.SUCCEEDED])
    expect(observer.jobStarted).toHaveBeenCalledOnce()
    expect(observer.jobFinished).toHaveBeenCalledExactlyOnceWith(AttemptResult.SUCCEEDED, {
      durationMs: expect.any(Number) as number,
      isFinal: true,
    })
  })

  it('does not mark the video done before every width is stored', async () => {
    const job = await addVideo()
    const store = storage.store.bind(storage)

    vi.spyOn(storage, 'store').mockImplementationOnce(store).mockRejectedValueOnce(new Error('rejected'))

    await expect(createService().process(job, createContext())).rejects.toThrow('rejected')
    expect(Object.keys(listStored())).toEqual(['trips/a.mp4.320.jpg'])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, thumbnailWidths: [] })

    await createService().process(job, createContext())
    expect(await findVideo()).toMatchObject({ status: VideoStatus.DONE, thumbnailWidths: [320, 640] })
  })

  it.each([
    [VideoStatus.DONE, { result: AttemptResult.SUCCEEDED, images: 2 }],
    [VideoStatus.FAILED, { result: AttemptResult.FAILED, images: 0 }],
  ])('does not repeat a job that was queued again after the video was %s', async (status, { result, images }) => {
    const job = await addVideo()

    if (status === VideoStatus.FAILED) starter.behaviour = failWith('moov atom not found')

    await createService()
      .process(job, createContext())
      .catch(() => undefined)
    expect(await findVideo()).toMatchObject({ status })

    await createService().process(job, createContext())
    expect(starter.videoPaths).toHaveLength(1)
    expect(storage.files.size).toBe(images)
    expect(await listResults()).toEqual([result])
  })

  it('adds a width to a video that is already done', async () => {
    const job = await addVideo()

    await createService().process({ ...job, widths: [320] }, createContext())
    await createService().process(job, createContext())

    expect(await findVideo()).toMatchObject({ status: VideoStatus.DONE, thumbnailWidths: [320, 640] })
  })

  it('skips a video that is gone', async () => {
    const job = await addVideo()

    await addVideo('other.mp4')
    fileSystem.removeFile('/videos/trips/a.mp4')
    await createService().process(job, createContext())

    expect(starter.processes).toEqual([])
    expect(await listResults()).toEqual([AttemptResult.SUPERSEDED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, unfinishedAttempts: 0 })
  })

  it('skips a video that has changed', async () => {
    const job = await addVideo()

    fileSystem.addFile('/videos/trips/a.mp4', { size: 101 })
    await createService().process(job, createContext())

    expect(starter.processes).toEqual([])
    expect(await listResults()).toEqual([AttemptResult.SUPERSEDED])
  })

  it('skips a job whose version is no longer in the database', async () => {
    const job = await addVideo()

    await videoRepository.record([{ path: job.path, size: 101, modifiedAt: 1_000 }])
    await createService().process(job, createContext())

    expect(starter.processes).toEqual([])
    expect(await listResults()).toEqual([])
  })

  it('does not store a thumbnail when the video changed during generation', async () => {
    const job = await addVideo()

    starter.behaviour = async (process, images, videoPath) => {
      fileSystem.addFile(videoPath, { size: 101 })
      await succeed(process, images, videoPath)
    }
    await createService().process(job, createContext())

    expect(storage.files.size).toBe(0)
    expect(await listResults()).toEqual([AttemptResult.SUPERSEDED])
  })

  it('leaves the video pending after a failure that can be retried', async () => {
    const job = await addVideo()

    starter.behaviour = failWith('Conversion failed!')

    await expect(createService().process(job, createContext())).rejects.toThrow('Conversion failed!')
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, lastError: null, unfinishedAttempts: 0 })
    expect(await listResults()).toEqual([AttemptResult.FAILED])
    expect(observer.jobFinished).toHaveBeenCalledWith(
      AttemptResult.FAILED,
      expect.objectContaining({ isFinal: false }) as object,
    )
  })

  it('marks the video failed after the last attempt', async () => {
    const job = await addVideo()

    starter.behaviour = failWith('Conversion failed!')

    await expect(createService().process(job, createContext({ isLastAttempt: true }))).rejects.toThrow()
    expect(await findVideo()).toMatchObject({ status: VideoStatus.FAILED, lastError: 'Conversion failed!' })
    expect(observer.jobFinished).toHaveBeenCalledWith(
      AttemptResult.FAILED,
      expect.objectContaining({ isFinal: true }) as object,
    )
  })

  it('marks a corrupt video failed on the first attempt', async () => {
    const job = await addVideo()

    starter.behaviour = failWith('moov atom not found')

    await expect(createService().process(job, createContext())).rejects.toThrow(PermanentException)
    expect(await findVideo()).toMatchObject({ status: VideoStatus.FAILED, lastError: 'moov atom not found' })
  })

  it('records a timeout as such', async () => {
    const job = await addVideo()

    starter.behaviour = vi.fn()

    await expect(createService({ timeoutMs: 20 }).process(job, createContext({ isLastAttempt: true }))).rejects.toThrow(
      'timed out',
    )
    expect(await listResults()).toEqual([AttemptResult.TIMED_OUT])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.FAILED, lastError: 'timed out' })
  })

  it.each([
    { stderr: 'Could not seek to position 5.0', errorOutput: 'Could not seek to position 5.0' },
    { stderr: '', errorOutput: 'timed out' },
  ])('records "$errorOutput" when ffmpeg wrote "$stderr" before a timeout', async ({ stderr, errorOutput }) => {
    const job = await addVideo()

    starter.behaviour = process => {
      process.writeError(stderr)
    }

    await expect(createService({ timeoutMs: 20 }).process(job, createContext())).rejects.toThrow('timed out')
    expect(await connection.database.select().from(attempts)).toMatchObject([{ errorOutput }])
  })

  it('counts an unreadable file as a failed attempt', async () => {
    const job = await addVideo()

    await addVideo('other.mp4')
    fileSystem.failOn('/videos/trips/a.mp4', new Error('permission denied'))

    await expect(createService().process(job, createContext({ isLastAttempt: true }))).rejects.toThrow()
    expect(await findVideo()).toMatchObject({ status: VideoStatus.FAILED, lastError: 'permission denied' })
  })

  it('reports a last attempt that could not be recorded as a final failure', async () => {
    const job = await addVideo()

    vi.spyOn(attemptRepository, 'start').mockRejectedValueOnce(new Error('unexpected database error'))

    await expect(createService().process(job, createContext({ isLastAttempt: true }))).rejects.toThrow()
    expect(observer.jobFinished).toHaveBeenCalledWith(
      AttemptResult.FAILED,
      expect.objectContaining({ isFinal: true }) as object,
    )
  })

  it('records an interruption even if storage never answers', async () => {
    const job = await addVideo()
    const controller = new AbortController()
    const store = vi.spyOn(storage, 'store').mockReturnValue(new Promise(() => undefined))
    const processing = createService().process(job, createContext({ signal: controller.signal }))

    await expect.poll(() => store.mock.calls.length).toBe(1)
    controller.abort(new InterruptedException())

    await expect(processing).rejects.toThrow(InterruptedException)
    expect(await listResults()).toEqual([AttemptResult.INTERRUPTED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, unfinishedAttempts: 0 })
  })

  it('gives a video that crashed the worker twice its last try alone', async () => {
    const suspect = await addVideo('suspect.mp4')
    const healthy = await addVideo('healthy.mp4')
    const running: string[] = []
    const overlaps: number[] = []

    await crashWorker(suspect, 2)
    starter.behaviour = async (process, images, videoPath) => {
      running.push(videoPath)
      await new Promise(resolve => setTimeout(resolve, 30))
      overlaps.push(running.length)
      running.splice(running.indexOf(videoPath), 1)
      await succeed(process, images, videoPath)
    }

    const service = createService()

    await Promise.all([service.process(healthy, createContext()), service.process(suspect, createContext())])

    expect(overlaps).toEqual([1, 1])
    expect(await findVideo('suspect.mp4')).toMatchObject({ status: VideoStatus.DONE, unfinishedAttempts: 0 })
  })

  it('gives up on a video that crashed the worker three times', async () => {
    const job = await addVideo()

    await crashWorker(job, 3)
    await createService().process(job, createContext())

    expect(starter.processes).toEqual([])
    expect(await findVideo()).toMatchObject({
      status: VideoStatus.FAILED,
      lastError: 'the worker stopped 3 times while processing this video',
    })
    expect(observer.jobFinished).toHaveBeenCalledWith(
      AttemptResult.FAILED,
      expect.objectContaining({ isFinal: true }) as object,
    )
  })

  it('waits for storage without using up an attempt', async () => {
    const job = await addVideo()

    storage.failNext(new UnavailableException('storage is down'), new UnavailableException('storage is down'))
    await createService().process(job, createContext())

    expect(starter.processes).toHaveLength(1)
    expect(await listResults()).toEqual([AttemptResult.SUCCEEDED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.DONE })
  })

  it('stops storing when the video is replaced during an outage', async () => {
    const job = await addVideo()
    const store = storage.store.bind(storage)

    vi.spyOn(storage, 'store')
      .mockImplementationOnce(store)
      .mockImplementationOnce(() => {
        fileSystem.addFile('/videos/trips/a.mp4', { size: 101 })

        return Promise.reject(new UnavailableException('storage is down'))
      })

    await createService().process(job, createContext())

    expect(Object.keys(listStored())).toEqual(['trips/a.mp4.320.jpg'])
    expect(await listResults()).toEqual([AttemptResult.SUPERSEDED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, thumbnailWidths: [] })
  })

  it('waits for a drive that disconnects while ffmpeg runs, without starting ffmpeg until it is back', async () => {
    const job = await addVideo()

    starter.behaviour = process => {
      fileSystem.disconnect()
      process.exit(1, 'No such file or directory')
    }

    const processing = createService().process(job, createContext())

    await expect.poll(() => fileSystem.listedPaths.length).toBeGreaterThanOrEqual(3)
    expect(starter.videoPaths).toHaveLength(1)

    starter.behaviour = succeed
    fileSystem.reconnect()
    await processing

    expect(starter.videoPaths).toHaveLength(2)
    expect(await listResults()).toEqual([AttemptResult.SUCCEEDED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.DONE })
  })

  it('waits for a drive that is disconnected before ffmpeg starts', async () => {
    const job = await addVideo()

    fileSystem.disconnect()
    setTimeout(() => {
      fileSystem.reconnect()
    }, 30)
    await createService().process(job, createContext())

    expect(await listResults()).toEqual([AttemptResult.SUCCEEDED])
  })

  it('takes no more jobs while too many operations are stuck', async () => {
    const job = await addVideo()
    const stuckOperation = Promise.withResolvers<undefined>()

    for (let count = 0; count < 4; count++) stuck.track(stuckOperation.promise.then())

    const processing = createService().process(job, createContext())

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await listResults()).toEqual([])

    stuckOperation.resolve(undefined)
    await processing
    expect(await listResults()).toEqual([AttemptResult.SUCCEEDED])
  })

  it('leaves the video pending when an outage lasts too long', async () => {
    const job = await addVideo()

    fileSystem.disconnect()

    await expect(createService({ maxWaitMs: 20 }).process(job, createContext())).rejects.toThrow(OutageTimeoutException)
    expect(await listResults()).toEqual([AttemptResult.INTERRUPTED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, unfinishedAttempts: 0 })
  })

  it('records an interruption without counting it as a crash', async () => {
    const job = await addVideo()
    const controller = new AbortController()

    starter.behaviour = () => {
      controller.abort(new InterruptedException())
    }

    await expect(
      createService().process(job, createContext({ signal: controller.signal, isLastAttempt: true })),
    ).rejects.toThrow(InterruptedException)
    expect(await listResults()).toEqual([AttemptResult.INTERRUPTED])
    expect(await findVideo()).toMatchObject({ status: VideoStatus.PENDING, unfinishedAttempts: 0 })
    expect(observer.jobFinished).toHaveBeenCalledWith(
      AttemptResult.INTERRUPTED,
      expect.objectContaining({ isFinal: false }) as object,
    )
  })
})
