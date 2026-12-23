import { join } from 'node:path/posix'

import type { Logger } from 'pino'

import type { VideoRecord } from '#src/infrastructure/database/schema'
import type VideoRepository from '#src/infrastructure/database/VideoRepository'
import type FileSystemInterface from '#src/infrastructure/filesystem/FileSystemInterface'
import type SourceFolder from '#src/infrastructure/filesystem/SourceFolder'
import { createThumbnailKey } from '#src/infrastructure/storage/createThumbnailKey'
import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'
import UnavailableException from '#src/shared/exceptions/UnavailableException'

export type PruneSummary = {
  removable: string[]
  storedElsewhere: string[]
  removed: number
  failed: number
  isBlocked: boolean
  missing: number
  total: number
}

const DAY_MS = 24 * 60 * 60 * 1_000

export type PruneServiceDependencies = {
  videos: VideoRepository
  storage: ThumbnailStorageInterface
  fileSystem: FileSystemInterface
  sourceFolder: SourceFolder
  logger: Logger
}

export type PruneServiceOptions = {
  retentionDays: number
  maxMissingRatio: number
  minMissingCount: number
}

export type PruneOptions = {
  sourceDir: string
  widths: number[]
  apply: boolean
  force: boolean
  signal: AbortSignal
}

export default class PruneService {
  constructor(
    private readonly dependencies: PruneServiceDependencies,
    private readonly options: PruneServiceOptions = { retentionDays: 7, maxMissingRatio: 0.1, minMissingCount: 10 },
  ) {}

  public async prune({ sourceDir, widths, apply, force, signal }: PruneOptions): Promise<PruneSummary> {
    const { videos, sourceFolder } = this.dependencies

    await sourceFolder.assertAvailable()

    const { missing, total } = await videos.countMissing()
    const { removable, storedElsewhere } = await this.findThumbnails(await this.listRemovable(), signal)
    const summary: PruneSummary = {
      removable: removable.map(({ path }) => path),
      storedElsewhere,
      removed: 0,
      failed: 0,
      isBlocked: !force && this.isSuspicious(missing, total),
      missing,
      total,
    }

    if (!apply || summary.isBlocked) return summary

    for (const video of removable) {
      signal.throwIfAborted()

      try {
        if (await this.removeIfGone(video, sourceDir, widths)) summary.removed++
      } catch (error) {
        if (error instanceof UnavailableException) throw error

        this.dependencies.logger.warn({ path: video.path, error }, 'Could not remove a thumbnail')
        summary.failed++
      }
    }

    return summary
  }

  private async listRemovable() {
    const { videos } = this.dependencies
    const now = await videos.currentTime()

    return await videos.listRemovable(new Date(now.getTime() - this.options.retentionDays * DAY_MS))
  }

  private async findThumbnails(videos: VideoRecord[], signal: AbortSignal) {
    const removable: VideoRecord[] = []
    const storedElsewhere: string[] = []

    for (const video of videos) {
      signal.throwIfAborted()

      const otherLocation = await this.findOtherLocation(video)

      if (otherLocation) storedElsewhere.push(otherLocation)
      else removable.push(video)
    }

    return { removable, storedElsewhere }
  }

  private async findOtherLocation({ thumbnailKeys, thumbnailLocation }: VideoRecord) {
    const { storage } = this.dependencies

    if (!thumbnailLocation || thumbnailLocation === storage.location) return null

    for (const key of thumbnailKeys) {
      if (await storage.exists(key)) return null
    }

    return thumbnailLocation
  }

  private isSuspicious(missing: number, total: number) {
    const { minMissingCount, maxMissingRatio } = this.options

    return missing > minMissingCount && missing > total * maxMissingRatio
  }

  private async removeIfGone({ id, path, thumbnailKeys }: VideoRecord, sourceDir: string, widths: number[]) {
    const { videos, storage, fileSystem, sourceFolder } = this.dependencies

    if (await fileSystem.getFileInfo(join(sourceDir, path))) {
      await videos.clearMissing(id)

      return false
    }

    await sourceFolder.assertAvailable()

    for (const key of new Set([...thumbnailKeys, ...widths.map(width => createThumbnailKey(path, width))])) {
      await storage.delete(key)
    }

    const isRemoved = await videos.removeMissing(id)

    if (!isRemoved) await videos.markPending([id])

    return isRemoved
  }
}
