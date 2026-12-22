import type { Logger } from 'pino'

import { abortable } from '#src/common/utils/abortable'
import { delay } from '#src/common/utils/delay'
import VideoStatus from '#src/modules/catalog/constants/VideoStatus.enum.constant'
import type { VideoRecord } from '#src/modules/catalog/types/VideoRecord.type'
import type VideoRepository from '#src/modules/catalog/Video.repository'
import type JobProducerInterface from '#src/modules/queue/interfaces/JobProducer.interface'
import type { ScannedVideo } from '#src/modules/scanner/types/ScannedVideo.type'
import type { ScanSummary } from '#src/modules/scanner/types/ScanSummary.type'
import type VideoScanner from '#src/modules/scanner/Video.scanner'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'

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

  private async processBatch(batch: ScannedVideo[], { verify, signal }: ScanOptions) {
    const { videos } = this.dependencies
    const settlingIds = await videos.touch(batch.filter(({ isSettling }) => isSettling).map(({ path }) => path))
    const records = await videos.record(batch.filter(({ isSettling }) => !isSettling))
    const pending = records.filter(({ status }) => status === VideoStatus.PENDING)

    if (verify) pending.push(...(await this.resetVideosWithoutThumbnail(records)))

    await this.enqueue(pending, signal)

    return { ids: [...settlingIds, ...records.map(({ id }) => id)], queued: pending.length }
  }

  private async enqueue(pending: VideoRecord[], signal: AbortSignal) {
    if (!pending.length) return

    await this.waitForCapacity(signal)

    const jobs = pending.map(({ id, path, size, modifiedAt }) => ({ videoId: id, path, size, modifiedAt }))

    await abortable(this.dependencies.producer.enqueue(jobs), signal)
  }

  private async resetVideosWithoutThumbnail(records: VideoRecord[]) {
    const { videos, storage } = this.dependencies

    const checks = records
      .filter(({ status }) => status === VideoStatus.DONE)
      .map(async record => ({
        record,
        isStored: record.thumbnailKey !== null && (await storage.exists(record.thumbnailKey)),
      }))

    const withoutThumbnail = (await Promise.all(checks)).filter(({ isStored }) => !isStored).map(({ record }) => record)

    await videos.markPending(withoutThumbnail.map(({ id }) => id))

    return withoutThumbnail
  }

  private async waitForCapacity(signal: AbortSignal) {
    const { producer } = this.dependencies

    while ((await abortable(producer.countWaiting(), signal)) > this.options.maxWaiting) {
      await delay(this.options.pollMs, signal)
    }

    signal.throwIfAborted()
  }
}
