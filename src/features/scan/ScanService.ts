import type { Logger } from 'pino'

import type VideoScanner from '#src/features/scan/VideoScanner'
import type { ScannedVideo } from '#src/features/scan/VideoScanner'
import type { VideoRecord } from '#src/infrastructure/database/schema'
import type VideoRepository from '#src/infrastructure/database/VideoRepository'
import VideoStatus from '#src/infrastructure/database/VideoStatus'
import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import { createThumbnailKey } from '#src/infrastructure/storage/createThumbnailKey'
import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'
import { abortable, delay } from '#src/shared/utils/waiting'

export type ScanSummary = {
  found: number
  queued: number
  missing: number
  unreadablePaths: string[]
}

export type ScanServiceDependencies = {
  scanner: VideoScanner
  videos: VideoRepository
  producer: JobProducerInterface
  storage: ThumbnailStorageInterface
  logger: Logger
}

export type ScanServiceOptions = {
  batchSize: number
  maxWaiting: number
  pollMs: number
}

export type ScanOptions = {
  sourceDir: string
  widths: number[]
  verify: boolean
  signal: AbortSignal
}

export default class ScanService {
  constructor(
    private readonly dependencies: ScanServiceDependencies,
    private readonly options: ScanServiceOptions = { batchSize: 500, maxWaiting: 10_000, pollMs: 1_000 },
  ) {}

  public async scan(options: ScanOptions): Promise<ScanSummary> {
    const { scanner, videos, logger } = this.dependencies
    const summary: ScanSummary = { found: 0, queued: 0, missing: 0, unreadablePaths: [] }

    const startedAt = await videos.currentTime()
    const scannedVideos = scanner.walk(options.sourceDir, {
      signal: options.signal,
      onUnreadable: (path, error) => {
        logger.warn({ path, error }, 'Skipped an unreadable path')
        summary.unreadablePaths.push(path)
      },
    })

    const seenIds: number[] = []

    for await (const batch of this.createBatches(scannedVideos)) {
      const { ids, queued } = await this.processBatch(batch, options)

      seenIds.push(...ids)
      summary.found += batch.length
      summary.queued += queued
    }

    options.signal.throwIfAborted()

    summary.missing = await videos.markMissing({
      seenIds,
      seenBefore: startedAt,
      unreadablePaths: summary.unreadablePaths,
    })

    return summary
  }

  private async *createBatches(scannedVideos: AsyncIterable<ScannedVideo>) {
    let batch: ScannedVideo[] = []

    for await (const video of scannedVideos) {
      batch.push(video)

      if (batch.length < this.options.batchSize) continue

      yield batch
      batch = []
    }

    if (batch.length) yield batch
  }

  private async processBatch(batch: ScannedVideo[], options: ScanOptions) {
    const { videos } = this.dependencies
    const settlingIds = await videos.clearMissingByPath(
      batch.filter(({ isSettling }) => isSettling).map(({ path }) => path),
    )
    const records = await videos.record(batch.filter(({ isSettling }) => !isSettling))
    const incomplete = await this.findIncomplete(records, options)
    const queued = [...records.filter(({ status }) => status === VideoStatus.PENDING), ...incomplete]

    await videos.markPending(incomplete.map(({ id }) => id))
    await this.enqueue(queued, options)

    return { ids: [...settlingIds, ...records.map(({ id }) => id)], queued: queued.length }
  }

  private async enqueue(records: VideoRecord[], { widths, signal }: ScanOptions) {
    if (!records.length) return

    await this.waitForCapacity(signal)

    const jobs = records.map(({ id, path, size, modifiedAt }) => ({ videoId: id, path, size, modifiedAt, widths }))

    await abortable(this.dependencies.producer.enqueue(jobs), signal)
  }

  private async findIncomplete(records: VideoRecord[], options: ScanOptions) {
    const checks = records
      .filter(({ status }) => status === VideoStatus.DONE)
      .map(async record => ({ record, isComplete: await this.isComplete(record, options) }))

    return (await Promise.all(checks)).filter(({ isComplete }) => !isComplete).map(({ record }) => record)
  }

  private async isComplete({ path, thumbnailWidths }: VideoRecord, { widths, verify }: ScanOptions) {
    if (!widths.every(width => thumbnailWidths.includes(width))) return false

    if (!verify) return true

    for (const width of widths) {
      if (!(await this.dependencies.storage.exists(createThumbnailKey(path, width)))) return false
    }

    return true
  }

  private async waitForCapacity(signal: AbortSignal) {
    const { producer } = this.dependencies

    while ((await abortable(producer.countWaiting(), signal)) > this.options.maxWaiting) {
      await delay(this.options.pollMs, signal)
    }

    signal.throwIfAborted()
  }
}
