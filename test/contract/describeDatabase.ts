import { setTimeout as sleep } from 'node:timers/promises'

import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import AttemptRepository from '#src/infrastructure/database/AttemptRepository'
import AttemptResult from '#src/infrastructure/database/AttemptResult'
import type { VideoRecord } from '#src/infrastructure/database/schema'
import { attempts, videos } from '#src/infrastructure/database/schema'
import SourceMismatchException from '#src/infrastructure/database/SourceMismatchException'
import SourceRepository from '#src/infrastructure/database/SourceRepository'
import VideoRepository from '#src/infrastructure/database/VideoRepository'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import { createJob } from '#test/helpers/createJob'
import type { TestDatabase } from '#test/helpers/createTestDatabase'

const file = { path: 'a.mp4', size: 100, modifiedAt: 1_000 }

export const describeDatabase = (name: string, createDatabase: () => Promise<TestDatabase>) => {
  describe(`database on ${name}`, () => {
    let connection: TestDatabase
    let videoRepository: VideoRepository
    let attemptRepository: AttemptRepository

    beforeAll(async () => {
      connection = await createDatabase()
      videoRepository = new VideoRepository(connection.database)
      attemptRepository = new AttemptRepository(connection.database)
    })

    beforeEach(async () => {
      await connection.clear()
    })

    afterAll(async () => {
      await connection.close()
    })

    const recordOne = async (changes: Partial<typeof file> = {}) => {
      const [video] = await videoRepository.record([{ ...file, ...changes }])

      if (!video) throw new Error('The video was not recorded')

      return video
    }

    const find = async (path = file.path) => {
      const [video] = await connection.database.select().from(videos).where(eq(videos.path, path))

      if (!video) throw new Error(`${path} is not in the database`)

      return video
    }

    const complete = async (video: VideoRecord, widths = [320, 640], location = '/thumbnails') => {
      const attempt = await attemptRepository.start(createJob(video, widths))

      if (!attempt) throw new Error('The attempt did not start')

      await attemptRepository.finish(attempt, {
        result: AttemptResult.SUCCEEDED,
        video: { status: VideoStatus.DONE, thumbnailWidths: widths, thumbnailLocation: location },
      })
    }

    const startNextScan = async () => {
      await sleep(5)

      return videoRepository.currentTime()
    }

    describe('VideoRepository', () => {
      it('records new files as pending', async () => {
        const records = await videoRepository.record([file, { ...file, path: 'b.mp4' }])

        expect(records.map(({ path, status }) => [path, status])).toEqual([
          ['a.mp4', VideoStatus.PENDING],
          ['b.mp4', VideoStatus.PENDING],
        ])
      })

      it('accepts an empty list', async () => {
        expect(await videoRepository.record([])).toEqual([])
        expect(await videoRepository.clearMissingByPath([])).toEqual([])
        await expect(videoRepository.markPending([])).resolves.toBeUndefined()
      })

      it('stores sizes above 2 GB exactly', async () => {
        expect((await recordOne({ size: 5_000_000_000 })).size).toBe(5_000_000_000)
      })

      it('keeps an unchanged video as it is', async () => {
        await complete(await recordOne())

        expect(await recordOne()).toMatchObject({ status: VideoStatus.DONE, thumbnailWidths: [320, 640] })
      })

      it('writes nothing when no video changed', async () => {
        const listRowVersions = async () => {
          const { rows } = (await connection.database.execute(
            sql`select path, xmin::text as writer, ctid::text as position from videos order by path`,
          )) as { rows: { path: string; writer: string; position: string }[] }

          return rows
        }

        await videoRepository.record([file, { ...file, path: 'b.mp4' }])

        const [first, second] = await listRowVersions()

        await videoRepository.record([file, { ...file, path: 'b.mp4', size: 101 }])

        const [firstAfter, secondAfter] = await listRowVersions()

        expect(firstAfter).toEqual(first)
        expect(secondAfter).not.toEqual(second)
      })

      it('returns changed, unchanged and new videos', async () => {
        await videoRepository.record([file, { ...file, path: 'b.mp4' }])

        const records = await videoRepository.record([
          file,
          { ...file, path: 'b.mp4', size: 101 },
          { ...file, path: 'c.mp4' },
        ])

        expect(records.map(({ path, size }) => [path, size]).sort()).toEqual([
          ['a.mp4', 100],
          ['b.mp4', 101],
          ['c.mp4', 100],
        ])
      })

      it.each([
        ['size', { size: 101 }],
        ['newer time', { modifiedAt: 2_000 }],
        ['older time', { modifiedAt: 500 }],
      ])('resets a video with a different %s', async (_, changes) => {
        const video = await recordOne()

        await attemptRepository.start(createJob(video))
        await videoRepository.fail(createJob(video), 'broken')

        expect(await recordOne(changes)).toMatchObject({
          ...changes,
          status: VideoStatus.PENDING,
          lastError: null,
          unfinishedAttempts: 0,
        })
      })

      it('marks videos missing once and keeps the original time', async () => {
        await videoRepository.record([file, { ...file, path: 'b.mp4' }])

        const seenBefore = await startNextScan()

        const seenIds = [(await recordOne()).id]

        expect(await videoRepository.markMissing({ seenIds, seenBefore, unreadablePaths: [] })).toBe(1)

        const { missingSince } = await find('b.mp4')

        expect(missingSince).toBeInstanceOf(Date)
        expect((await find()).missingSince).toBeNull()

        await sleep(5)
        expect(await videoRepository.markMissing({ seenIds, seenBefore, unreadablePaths: [] })).toBe(0)
        expect((await find('b.mp4')).missingSince).toEqual(missingSince)
      })

      it('does not mark a video missing that another scan has just found', async () => {
        await recordOne()

        const seenBefore = await startNextScan()

        await recordOne({ path: 'b.mp4' })

        expect(await videoRepository.markMissing({ seenIds: [], seenBefore, unreadablePaths: [] })).toBe(1)
        expect((await find('b.mp4')).missingSince).toBeNull()
      })

      it('clears the missing mark when a video is seen again', async () => {
        await videoRepository.record([file, { ...file, path: 'b.mp4' }])
        await videoRepository.markMissing({ seenIds: [], seenBefore: await startNextScan(), unreadablePaths: [] })

        await recordOne()
        await videoRepository.clearMissingByPath(['b.mp4'])

        expect((await find()).missingSince).toBeNull()
        expect((await find('b.mp4')).missingSince).toBeNull()
      })

      it('lists videos as removable once they have been missing for long enough', async () => {
        const setMissingSince = async (path: string, hoursAgo: number) => {
          await connection.database
            .update(videos)
            .set({ missingSince: sql`now() - make_interval(hours => ${hoursAgo})` })
            .where(eq(videos.path, path))
        }

        await videoRepository.record(['a.mp4', 'b.mp4', 'c.mp4'].map(path => ({ ...file, path })))
        await setMissingSince('b.mp4', 7 * 24 - 2)
        await setMissingSince('c.mp4', 7 * 24 + 2)

        expect((await videoRepository.listRemovable(7)).map(({ path }) => path)).toEqual(['c.mp4'])
      })

      it('protects only what is inside an unreadable path', async () => {
        const paths = ['trips/a.mp4', 'trips-2/a.mp4', '100%_done/a.mp4', '100x-done/a.mp4', 'single.mp4']

        await videoRepository.record(paths.map(path => ({ ...file, path })))
        await videoRepository.markMissing({
          seenIds: [],
          seenBefore: await startNextScan(),
          unreadablePaths: ['trips', '100%_done', 'single.mp4'],
        })

        const missing = (await connection.database.select().from(videos)).filter(({ missingSince }) => missingSince)

        expect(missing.map(({ path }) => path).sort()).toEqual(['100x-done/a.mp4', 'trips-2/a.mp4'])
      })

      it('marks a video as found without changing its version or status', async () => {
        await complete(await recordOne())

        const before = await find()

        expect(await videoRepository.clearMissingByPath(['a.mp4', 'unknown.mp4'])).toEqual([before.id])
        expect(await find()).toEqual(before)
      })

      it('marks videos pending by ID', async () => {
        const video = await recordOne()

        await complete(video)
        await videoRepository.markPending([video.id])

        expect((await find()).status).toBe(VideoStatus.PENDING)
      })

      it('counts videos by status, including those without any', async () => {
        await complete(await recordOne())
        await recordOne({ path: 'b.mp4' })
        await recordOne({ path: 'c.mp4' })

        expect(await videoRepository.countByStatus()).toEqual({ pending: 2, done: 1, failed: 0 })
      })

      it('marks failed videos for another try', async () => {
        const failedJob = createJob(await recordOne())

        await complete(await recordOne({ path: 'b.mp4' }))
        await attemptRepository.start(failedJob)
        await videoRepository.fail(failedJob, 'broken')

        expect(await videoRepository.retryFailed()).toBe(1)
        expect(await find()).toMatchObject({ status: VideoStatus.PENDING, lastError: null, unfinishedAttempts: 0 })
        expect((await find('b.mp4')).status).toBe(VideoStatus.DONE)
      })

      it('lists failures with the number of attempts for the current version', async () => {
        const failOnce = async (video: VideoRecord, result: AttemptResult) => {
          const attempt = await attemptRepository.start(createJob(video))

          if (attempt) await attemptRepository.finish(attempt, { result })
        }

        await failOnce(await recordOne(), AttemptResult.FAILED)

        const changed = await recordOne({ size: 101 })

        await failOnce(changed, AttemptResult.INTERRUPTED)
        await failOnce(changed, AttemptResult.TIMED_OUT)
        await failOnce(changed, AttemptResult.TIMED_OUT)
        await attemptRepository.start(createJob(changed))
        await videoRepository.fail(createJob(changed), 'timed out')

        const other = await recordOne({ path: 'b.mp4' })

        await videoRepository.fail(createJob(other), 'broken')
        await recordOne({ path: 'c.mp4' })

        expect(await videoRepository.listFailures(10)).toEqual([
          { path: 'a.mp4', error: 'timed out', attempts: 3 },
          { path: 'b.mp4', error: 'broken', attempts: 0 },
        ])
        expect(await videoRepository.listFailures(1)).toHaveLength(1)
      })

      it('leaves deleted videos out of the status', async () => {
        const deleted = await recordOne()

        await complete(await recordOne({ path: 'b.mp4' }))
        await videoRepository.fail(createJob(deleted), 'broken')
        await videoRepository.markMissing({
          seenIds: [(await find('b.mp4')).id],
          seenBefore: await startNextScan(),
          unreadablePaths: [],
        })

        expect(await videoRepository.countByStatus()).toEqual({ pending: 0, done: 1, failed: 0 })
        expect(await videoRepository.listFailures(10)).toEqual([])
        expect(await videoRepository.retryFailed()).toBe(0)
      })

      it('fails only the version the job was created for', async () => {
        const outdatedJob = createJob(await recordOne())
        const currentJob = createJob(await recordOne({ size: 101 }))

        await videoRepository.fail(outdatedJob, 'old')
        expect((await find()).status).toBe(VideoStatus.PENDING)

        await videoRepository.fail(currentJob, 'new')
        expect(await find()).toMatchObject({ status: VideoStatus.FAILED, lastError: 'new' })
      })
    })

    describe('AttemptRepository', () => {
      it('counts attempts that started and never finished', async () => {
        const job = createJob(await recordOne())

        await attemptRepository.start(job)
        await attemptRepository.start(job)

        expect(await videoRepository.findByJob(job)).toMatchObject({ unfinishedAttempts: 2 })
      })

      it.each(Object.values(AttemptResult))('resets the count after a result of %s', async result => {
        const job = createJob(await recordOne())

        await attemptRepository.start(job)

        const attempt = await attemptRepository.start(job)

        if (attempt) await attemptRepository.finish(attempt, { result, errorOutput: 'details' })

        const [, finished] = await connection.database.select().from(attempts).orderBy(attempts.id)

        expect(await videoRepository.findByJob(job)).toMatchObject({ unfinishedAttempts: 0 })
        expect(finished).toMatchObject({ result, errorOutput: 'details', size: 100, modifiedAt: 1_000 })
        expect(finished?.durationMs).toBeGreaterThanOrEqual(0)
      })

      it('applies the outcome to the video', async () => {
        const video = await recordOne()

        await complete(video)
        expect(await find()).toMatchObject({
          status: VideoStatus.DONE,
          thumbnailWidths: [320, 640],
          thumbnailKeys: ['a.mp4.320.jpg', 'a.mp4.640.jpg'],
          thumbnailLocation: '/thumbnails',
          lastError: null,
        })
      })

      it('knows the files of an attempt before they are stored, so that none is lost in a crash', async () => {
        await attemptRepository.start(createJob(await recordOne(), [320, 640]))

        const { thumbnailWidths, thumbnailKeys } = await find()

        expect(thumbnailWidths).toEqual([])
        expect(thumbnailKeys.sort()).toEqual(['a.mp4.320.jpg', 'a.mp4.640.jpg'])
      })

      it('adds the widths of later runs', async () => {
        const video = await recordOne()

        await complete(video, [320, 640])
        await complete(video, [640, 960])

        const { thumbnailWidths, thumbnailKeys } = await find()

        expect(thumbnailWidths.sort()).toEqual([320, 640, 960])
        expect(thumbnailKeys.sort()).toEqual(['a.mp4.320.jpg', 'a.mp4.640.jpg', 'a.mp4.960.jpg'])
      })

      it('forgets the widths of an earlier version or another location, but not their files', async () => {
        await complete(await recordOne(), [320, 640])
        await complete(await recordOne({ size: 101 }), [960])
        expect(await find()).toMatchObject({ thumbnailWidths: [960] })

        await complete(await recordOne({ size: 101 }), [1_280], '/elsewhere')
        expect(await find()).toMatchObject({ thumbnailWidths: [1_280], thumbnailLocation: '/elsewhere' })
        expect((await find()).thumbnailKeys).toHaveLength(4)
      })

      it('does not start or count for an outdated version', async () => {
        const outdatedJob = createJob(await recordOne())

        await recordOne({ size: 101 })

        expect(await attemptRepository.start(outdatedJob)).toBeNull()
        expect(await videoRepository.findByJob(outdatedJob)).toBeNull()
        expect((await find()).unfinishedAttempts).toBe(0)
      })

      it('leaves the video pending when its version changed during the attempt', async () => {
        const attempt = await attemptRepository.start(createJob(await recordOne()))

        await recordOne({ size: 101 })

        if (attempt) {
          await attemptRepository.finish(attempt, {
            result: AttemptResult.SUCCEEDED,
            video: { status: VideoStatus.DONE, thumbnailWidths: [640], thumbnailLocation: '/thumbnails' },
          })
        }

        expect((await find()).status).toBe(VideoStatus.PENDING)
      })
    })

    describe('SourceRepository', () => {
      it('binds the database to one source folder', async () => {
        const sourceRepository = new SourceRepository(connection.database)
        const source = await sourceRepository.bind('/videos', { relocate: false })

        expect(source.path).toBe('/videos')
        expect(await sourceRepository.bind('/videos', { relocate: false })).toEqual(source)
        await expect(sourceRepository.bind('/other', { relocate: false })).rejects.toThrow(SourceMismatchException)
      })

      it('finds the source folder without choosing one', async () => {
        const sourceRepository = new SourceRepository(connection.database)

        expect(await sourceRepository.find('/other')).toBeNull()

        const source = await sourceRepository.bind('/videos', { relocate: false })

        expect(await sourceRepository.find('/videos')).toEqual(source)
        await expect(sourceRepository.find('/other')).rejects.toThrow(SourceMismatchException)
      })

      it('accepts a moved source folder when asked to, and keeps its library ID', async () => {
        const sourceRepository = new SourceRepository(connection.database)
        const { libraryId } = await sourceRepository.bind('/videos', { relocate: false })

        expect(libraryId).toMatch(/^[\da-f-]{36}$/)
        expect(await sourceRepository.bind('/moved', { relocate: true })).toMatchObject({ path: '/moved', libraryId })
        expect(await sourceRepository.find('/moved')).toMatchObject({ libraryId })
      })
    })
  })
}
