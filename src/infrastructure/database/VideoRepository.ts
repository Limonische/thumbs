import { and, count, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'

import AttemptResult from '#src/infrastructure/database/AttemptResult'
import DatabaseRepository from '#src/infrastructure/database/DatabaseRepository'
import type { VideoRecord } from '#src/infrastructure/database/schema'
import { attempts, videos } from '#src/infrastructure/database/schema'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'

export type VideoFile = {
  path: string
  size: number
  modifiedAt: number
}

export type VideoFailure = {
  path: string
  error: string
  attempts: number
}

export const matchesJob = ({ videoId, size, modifiedAt }: ThumbnailJob) =>
  and(eq(videos.id, videoId), eq(videos.size, size), eq(videos.modifiedAt, modifiedAt))

export type MarkMissingOptions = {
  seenIds: number[]
  seenBefore: Date
  unreadablePaths: string[]
}

export default class VideoRepository extends DatabaseRepository {
  public async currentTime() {
    const { rows } = (await this.query(database =>
      database.execute(sql`select extract(epoch from now()) * 1000 as time`),
    )) as {
      rows: { time: string }[]
    }

    return new Date(Math.floor(Number(rows[0]?.time)))
  }

  public async record(files: VideoFile[]): Promise<VideoRecord[]> {
    const unchanged = await this.listUnchanged(files)
    const unchangedPaths = new Set(unchanged.map(({ path }) => path))
    const recorded = await this.upsert(files.filter(({ path }) => !unchangedPaths.has(path)))

    return [...unchanged, ...recorded]
  }

  public async clearMissingByPath(paths: string[]) {
    if (!paths.length) return []

    const cleared = await this.query(database =>
      database
        .update(videos)
        .set({ missingSince: null })
        .where(inArray(videos.path, paths))
        .returning({ id: videos.id }),
    )

    return cleared.map(({ id }) => id)
  }

  public async markMissing({ seenIds, seenBefore, unreadablePaths }: MarkMissingOptions) {
    const isSeen = sql`exists (
      select 1 from unnest(${sql.param(seenIds)}::bigint[]) as seen(id) where seen.id = ${videos.id}
    )`
    const isProtected = sql`exists (
      select 1 from unnest(${sql.param(unreadablePaths)}::text[]) as unreadable(path)
      where ${videos.path} = unreadable.path or starts_with(${videos.path}, unreadable.path || '/')
    )`

    const marked = await this.query(database =>
      database
        .update(videos)
        .set({ missingSince: sql`now()` })
        .where(
          and(lt(videos.foundAt, seenBefore), isNull(videos.missingSince), sql`not ${isSeen}`, sql`not ${isProtected}`),
        )
        .returning({ id: videos.id }),
    )

    return marked.length
  }

  public async markPending(ids: number[]) {
    if (!ids.length) return

    await this.query(database =>
      database.update(videos).set({ status: VideoStatus.PENDING }).where(inArray(videos.id, ids)),
    )
  }

  public async findByJob(job: ThumbnailJob): Promise<VideoRecord | null> {
    const [video] = await this.query(database => database.select().from(videos).where(matchesJob(job)))

    return video ?? null
  }

  public async fail(job: ThumbnailJob, error: string) {
    await this.query(database =>
      database.update(videos).set({ status: VideoStatus.FAILED, lastError: error }).where(matchesJob(job)),
    )
  }

  public async countByStatus(): Promise<Record<VideoStatus, number>> {
    const counts = await this.query(database =>
      database.select({ status: videos.status, count: count() }).from(videos).groupBy(videos.status),
    )

    return {
      [VideoStatus.PENDING]: 0,
      [VideoStatus.DONE]: 0,
      [VideoStatus.FAILED]: 0,
      ...Object.fromEntries(counts.map(({ status, count }) => [status, count])),
    }
  }

  public async retryFailed() {
    const retried = await this.query(database =>
      database
        .update(videos)
        .set({ status: VideoStatus.PENDING, lastError: null, unfinishedAttempts: 0 })
        .where(eq(videos.status, VideoStatus.FAILED))
        .returning({ id: videos.id }),
    )

    return retried.length
  }

  public async listFailures(limit: number): Promise<VideoFailure[]> {
    const isCountedAttempt = and(
      eq(attempts.videoId, videos.id),
      eq(attempts.size, videos.size),
      eq(attempts.modifiedAt, videos.modifiedAt),
      or(isNull(attempts.result), inArray(attempts.result, [AttemptResult.FAILED, AttemptResult.TIMED_OUT])),
    )

    return this.query(database =>
      database
        .select({
          path: videos.path,
          error: sql<string>`coalesce(${videos.lastError}, '')`,
          attempts: count(attempts.id),
        })
        .from(videos)
        .leftJoin(attempts, isCountedAttempt)
        .where(eq(videos.status, VideoStatus.FAILED))
        .groupBy(videos.id)
        .orderBy(videos.path)
        .limit(limit),
    )
  }

  public async countMissing() {
    const [counts] = await this.query(database =>
      database.select({ missing: count(videos.missingSince), total: count() }).from(videos),
    )

    return { missing: counts?.missing ?? 0, total: counts?.total ?? 0 }
  }

  public async listRemovable(retentionDays: number): Promise<VideoRecord[]> {
    const missingBefore = sql`now() - make_interval(days => ${retentionDays})`

    return this.query(database =>
      database.select().from(videos).where(lt(videos.missingSince, missingBefore)).orderBy(videos.path),
    )
  }

  public async clearMissing(id: number) {
    await this.query(database => database.update(videos).set({ missingSince: null }).where(eq(videos.id, id)))
  }

  public async removeMissing(id: number) {
    const removed = await this.query(database =>
      database
        .delete(videos)
        .where(and(eq(videos.id, id), isNotNull(videos.missingSince)))
        .returning({ id: videos.id }),
    )

    return removed.length > 0
  }

  private async listUnchanged(files: VideoFile[]) {
    if (!files.length) return []

    const filesByPath = new Map(files.map(file => [file.path, file]))
    const known = await this.query(database =>
      database
        .select()
        .from(videos)
        .where(
          and(sql`${videos.path} = any(${sql.param([...filesByPath.keys()])}::text[])`, isNull(videos.missingSince)),
        ),
    )

    return known.filter(({ path, size, modifiedAt }) => {
      const file = filesByPath.get(path)

      return file?.size === size && file.modifiedAt === modifiedAt
    })
  }

  private async upsert(files: VideoFile[]): Promise<VideoRecord[]> {
    if (!files.length) return []

    const isChanged = sql`(${videos.size}, ${videos.modifiedAt}) is distinct from (excluded."size", excluded."modifiedAt")`

    return this.query(database =>
      database
        .insert(videos)
        .values(files.map(({ path, size, modifiedAt }) => ({ path, size, modifiedAt })))
        .onConflictDoUpdate({
          target: videos.path,
          set: {
            size: sql`excluded."size"`,
            modifiedAt: sql`excluded."modifiedAt"`,
            status: sql`case when ${isChanged} then ${VideoStatus.PENDING} else ${videos.status} end`,
            lastError: sql`case when ${isChanged} then null else ${videos.lastError} end`,
            thumbnailWidths: sql`case when ${isChanged} then '{}' else ${videos.thumbnailWidths} end`,
            unfinishedAttempts: sql`case when ${isChanged} then 0 else ${videos.unfinishedAttempts} end`,
            foundAt: sql`now()`,
            missingSince: null,
          },
        })
        .returning(),
    )
  }
}
