import type { Services } from '#src/commands/utils/createServices'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import ExclusiveLock from '#src/modules/resilience/Exclusive.lock'
import type OutageGuard from '#src/modules/resilience/Outage.guard'
import { createFfmpegStarter } from '#src/modules/thumbnail/BestFrame.process'
import type ProcessingObserverInterface from '#src/modules/thumbnail/ProcessingObserver.interface'
import ThumbnailGenerator from '#src/modules/thumbnail/Thumbnail.generator'
import ThumbnailService from '#src/modules/thumbnail/Thumbnail.service'

const KILL_GRACE_MS = 5_000
const MAX_UNFINISHED_ATTEMPTS = 3
const SEARCH_SHARE_OF_TIMEOUT = 0.25

export type CreateThumbnailServiceOptions = Services & {
  database: OpenDatabase
  outages: OutageGuard
  observer: ProcessingObserverInterface
}

export const createThumbnailService = ({
  config,
  sourceDir,
  sourceFolder,
  fileSystem,
  storage,
  stuck,
  logger,
  database,
  outages,
  observer,
}: CreateThumbnailServiceOptions) => {
  const startProcess = createFfmpegStarter(config, { maxSearchMs: config.timeoutMs * SEARCH_SHARE_OF_TIMEOUT })
  const generator = new ThumbnailGenerator(startProcess, stuck, {
    timeoutMs: config.timeoutMs,
    killGraceMs: KILL_GRACE_MS,
  })

  return new ThumbnailService(
    {
      fileSystem,
      source: sourceFolder,
      generator,
      storage,
      videos: database.videos,
      attempts: database.attempts,
      lock: new ExclusiveLock(),
      stuck,
      outages,
      observer,
      logger,
    },
    { sourceDir, maxUnfinishedAttempts: MAX_UNFINISHED_ATTEMPTS },
  )
}
