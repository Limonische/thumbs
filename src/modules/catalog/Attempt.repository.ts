import { eq, sql } from 'drizzle-orm'

import AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'
import VideoStatus from '#src/modules/catalog/constants/VideoStatus.enum.constant'
import type { AttemptOutcome, StartedAttempt } from '#src/modules/catalog/types/Attempt.type'
import { matchesJob } from '#src/modules/catalog/utils/matchesJob'
import type { Database } from '#src/modules/database/createDatabase'
import { attempts, videos } from '#src/modules/database/Database.schema'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export default class AttemptRepository {
  constructor(private readonly database: Database) {}

  public async start(job: ThumbnailJob): Promise<StartedAttempt | null> {
    return await this.database.transaction(async transaction => {
      const [video] = await transaction
        .update(videos)
        .set({ unfinishedAttempts: sql`${videos.unfinishedAttempts} + 1` })
        .where(matchesJob(job))
        .returning({ id: videos.id })

      if (!video) return null

      const { size, modifiedAt } = job
      const [attempt] = await transaction.insert(attempts).values({ videoId: video.id, size, modifiedAt }).returning()

      return attempt ? { id: attempt.id, job, startedAt: attempt.startedAt } : null
    })
  }

  public async finish({ id, job }: StartedAttempt, { result, errorOutput, video }: AttemptOutcome) {
    await this.database.transaction(async transaction => {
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
    })
  }

  public async recordSuperseded({ videoId, size, modifiedAt }: ThumbnailJob) {
    await this.database.transaction(async transaction => {
      const [video] = await transaction
        .select({ id: videos.id })
        .from(videos)
        .where(eq(videos.id, videoId))
        .for('key share')

      if (!video) return

      await transaction
        .insert(attempts)
        .values({ videoId, size, modifiedAt, durationMs: 0, result: AttemptResult.SUPERSEDED })
    })
  }

  private createVideoChanges(video: AttemptOutcome['video']) {
    if (!video) return {}

    if (video.status === VideoStatus.FAILED) return { status: video.status, lastError: video.error }

    return { status: video.status, thumbnailKey: video.thumbnailKey, lastError: null }
  }
}
