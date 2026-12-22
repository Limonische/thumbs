import type { Services } from '#src/commands/utils/createServices'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import CrashGuard from '#src/modules/resilience/CrashGuard'
import type OutageGuard from '#src/modules/resilience/OutageGuard'
import { createBestFrameStarter } from '#src/modules/thumbnail/BestFrameProcess'
import type ProcessingObserverInterface from '#src/modules/thumbnail/ProcessingObserverInterface'
import ThumbnailGenerator from '#src/modules/thumbnail/ThumbnailGenerator'
import ThumbnailService from '#src/modules/thumbnail/ThumbnailService'

const KILL_GRACE_MS = 5_000
const SEARCH_SHARE_OF_TIMEOUT = 0.25

export type CreateThumbnailServiceOptions = Services & {
  database: OpenDatabase
  outages: OutageGuard
  observer: ProcessingObserverInterface
}

export const createThumbnailService = ({
  config,
  sourceFolder,
  storage,
  stuck,
  logger,
  database,
  outages,
  observer,
}: CreateThumbnailServiceOptions) => {
  const startProcess = createBestFrameStarter(config, { maxSearchMs: config.timeoutMs * SEARCH_SHARE_OF_TIMEOUT })
  const generator = new ThumbnailGenerator(startProcess, stuck, {
    timeoutMs: config.timeoutMs,
    killGraceMs: KILL_GRACE_MS,
  })

  return new ThumbnailService({
    sourceFolder,
    generator,
    storage,
    videos: database.videos,
    attempts: database.attempts,
    crashes: new CrashGuard(),
    stuck,
    outages,
    observer,
    logger,
  })
}
