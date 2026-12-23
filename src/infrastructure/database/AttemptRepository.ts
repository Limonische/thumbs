import { eq, sql } from 'drizzle-orm'

import type AttemptResult from '#src/infrastructure/database/AttemptResult'
import DatabaseRepository from '#src/infrastructure/database/DatabaseRepository'
import { attempts, videos } from '#src/infrastructure/database/schema'
import { matchesJob } from '#src/infrastructure/database/VideoRepository'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'
import { createThumbnailKey } from '#src/infrastructure/storage/createThumbnailKey'

export type StartedAttempt = {
  id: number
  job: ThumbnailJob
  startedAt: Date
}

export type AttemptOutcome = {
  result: AttemptResult
  errorOutput?: string
  video?:
    | { status: VideoStatus.DONE; thumbnailWidths: number[]; thumbnailLocation: string }
    | { status: VideoStatus.FAILED; error: string }
}

export default class AttemptRepository extends DatabaseRepository {
  public async start(job: ThumbnailJob): Promise<StartedAttempt | null> {
    const keys = job.widths.map(width => createThumbnailKey(job.path, width))

    return await this.query(database =>
      database.transaction(async transaction => {
        const [video] = await transaction
          .update(videos)
          .set({
            unfinishedAttempts: sql`${videos.unfinishedAttempts} + 1`,
            thumbnailKeys: sql`array(select distinct unnest(${videos.thumbnailKeys} || ${sql.param(keys)}::text[]))`,
          })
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

    const widths = sql`${sql.param(video.thumbnailWidths)}::integer[]`

    return {
      ...video,
      thumbnailWidths: sql`case when ${videos.thumbnailLocation} = ${video.thumbnailLocation}
        then array(select distinct unnest(${videos.thumbnailWidths} || ${widths})) else ${widths} end`,
      lastError: null,
    }
  }
}
