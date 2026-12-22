import { eq, sql } from 'drizzle-orm'

import type AttemptResult from '#src/modules/database/AttemptResult.enum.constant'
import DatabaseRepository from '#src/modules/database/Database.repository'
import { attempts, videos } from '#src/modules/database/Database.schema'
import { matchesJob } from '#src/modules/database/Video.repository'
import VideoStatus from '#src/modules/database/VideoStatus.enum.constant'
import type { ThumbnailJob } from '#src/modules/queue/JobProducer.interface'

export type StartedAttempt = {
  id: number
  job: ThumbnailJob
  startedAt: Date
}

export type AttemptOutcome = {
  result: AttemptResult
  errorOutput?: string
  video?:
    | { status: VideoStatus.DONE; thumbnailKey: string; thumbnailLocation: string }
    | { status: VideoStatus.FAILED; error: string }
}

export default class AttemptRepository extends DatabaseRepository {
  public async start(job: ThumbnailJob): Promise<StartedAttempt | null> {
    return await this.query(database =>
      database.transaction(async transaction => {
        const [video] = await transaction
          .update(videos)
          .set({ unfinishedAttempts: sql`${videos.unfinishedAttempts} + 1` })
          .where(matchesJob(job))
          .returning({ id: videos.id })

        if (!video) return null

        const { size, modifiedAt } = job
        const [attempt] = await transaction.insert(attempts).values({ videoId: video.id, size, modifiedAt }).returning()

        return attempt ? { id: attempt.id, job, startedAt: attempt.startedAt } : null
      }),
    )
  }

  public async finish({ id, job }: StartedAttempt, { result, errorOutput, video }: AttemptOutcome) {
    await this.query(database =>
      database.transaction(async transaction => {
        await transaction
          .update(attempts)
          .set({
            result,
            errorOutput,
            durationMs: sql`extract(epoch from clock_timestamp() - ${attempts.startedAt}) * 1000`,
          })
          .where(eq(attempts.id, id))

        await transaction
          .update(videos)
          .set({ unfinishedAttempts: 0, ...this.createVideoChanges(video) })
          .where(matchesJob(job))
      }),
    )
  }

  private createVideoChanges(video: AttemptOutcome['video']) {
    if (!video) return {}

    if (video.status === VideoStatus.FAILED) return { status: video.status, lastError: video.error }

    return { ...video, lastError: null }
  }
}
