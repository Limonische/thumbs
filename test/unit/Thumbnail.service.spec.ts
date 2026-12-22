import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import PermanentException from '#src/common/exceptions/Permanent.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import AttemptRepository from '#src/modules/database/Attempt.repository'
import AttemptResult from '#src/modules/database/AttemptResult.enum.constant'
import { attempts, videos } from '#src/modules/database/Database.schema'
import VideoRepository from '#src/modules/database/Video.repository'
import VideoStatus from '#src/modules/database/VideoStatus.enum.constant'
import SourceFolder from '#src/modules/file-system/Source.folder'
import type { AttemptContext } from '#src/modules/queue/JobConsumer.interface'
import type { ThumbnailJob } from '#src/modules/queue/JobProducer.interface'
import ExclusiveLock from '#src/modules/resilience/Exclusive.lock'
import OutageGuard from '#src/modules/resilience/Outage.guard'
import OutageTimeoutException from '#src/modules/resilience/OutageTimeout.exception'
import StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'
import type ProcessingObserverInterface from '#src/modules/thumbnail/ProcessingObserver.interface'
import ThumbnailGenerator from '#src/modules/thumbnail/Thumbnail.generator'
import ThumbnailService from '#src/modules/thumbnail/Thumbnail.service'
import { createJob } from '#test/fakes/createJob'
import type { TestDatabase } from '#test/fakes/createTestDatabase'
import { createTestDatabase } from '#test/fakes/createTestDatabase'
import { failWith, FakeProcessStarter, succeed } from '#test/fakes/Fake.thumbnail-process'
import MemoryFileSystem from '#test/fakes/Memory.file-system'
import MemoryStorage from '#test/fakes/Memory.storage'
import { silentLogger } from '#test/fakes/silentLogger'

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
    new ThumbnailService(
      {
        fileSystem,
        source: new SourceFolder(fileSystem, '/videos'),
        generator: new ThumbnailGenerator(starter.start, stuck, { timeoutMs, killGraceMs: 100 }),
        storage,
        videos: videoRepository,
        attempts: attemptRepository,
        lock: new ExclusiveLock(),
        stuck,
        outages: new OutageGuard({ maxWaitMs, initialDelayMs: 5, maxDelayMs: 5, interruptGraceMs: 20 }, silentLogger),
        observer,
        logger: silentLogger,
      },
      { sourceDir: '/videos', maxUnfinishedAttempts: 3 },
    )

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
  const listResults = async () =>
    (await connection.database.select().from(attempts).orderBy(attempts.id)).map(({ result }) => result)

  it('stores the thumbnail and marks the video done', async () => {
    const job = await addVideo()

    await createService().process(job, createContext())

    expect(starter.videoPaths).toEqual(['/videos/trips/a.mp4'])
    expect(storage.files.get('trips/a.mp4.jpg')?.toString()).toBe('image')
    expect(await findVideo()).toMatchObject({
      status: VideoStatus.DONE,
      thumbnailKey: 'trips/a.mp4.jpg',
      thumbnailLocation: 'memory',
    })
    expect(await listResults()).toEqual([AttemptResult.SUCCEEDED])
    expect(observer.jobStarted).toHaveBeenCalledOnce()
    expect(observer.jobFinished).toHaveBeenCalledExactlyOnceWith(AttemptResult.SUCCEEDED, {
      durationMs: expect.any(Number) as number,
      isFinal: true,
    })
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

    starter.behaviour = async (process, outputPath, videoPath) => {
      fileSystem.addFile(videoPath, { size: 101 })
      await succeed(process, outputPath, videoPath)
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
    controller.abort()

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
    starter.behaviour = async (process, outputPath, videoPath) => {
      running.push(videoPath)
      await new Promise(resolve => setTimeout(resolve, 30))
      overlaps.push(running.length)
      running.splice(running.indexOf(videoPath), 1)
      await succeed(process, outputPath, videoPath)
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
      controller.abort()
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
