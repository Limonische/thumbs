import { createBestFrameStarter } from '#src/features/thumbnail/BestFrameProcess'
import ThumbnailGenerator from '#src/features/thumbnail/ThumbnailGenerator'
import ThumbnailService from '#src/features/thumbnail/ThumbnailService'
import type { OpenDatabase } from '#src/infrastructure/database/openDatabase'
import type ProcessingObserverInterface from '#src/infrastructure/metrics/ProcessingObserverInterface'
import type { Dependencies } from '#src/setup/createDependencies'
import CrashGuard from '#src/shared/resilience/CrashGuard'
import type OutageGuard from '#src/shared/resilience/OutageGuard'

const KILL_GRACE_MS = 5_000
const SEARCH_SHARE_OF_TIMEOUT = 0.25

export type CreateThumbnailServiceOptions = Dependencies & {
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
