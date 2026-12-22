import type { Logger } from 'pino'

import type { AppConfig } from '#src/common/App.config'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import type FileSystemInterface from '#src/modules/file-system/FileSystem.interface'
import SourceFolder from '#src/modules/file-system/Source.folder'
import ExclusiveLock from '#src/modules/resilience/Exclusive.lock'
import type OutageGuard from '#src/modules/resilience/Outage.guard'
import type StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorage.interface'
import { createFfmpegStarter } from '#src/modules/thumbnail/BestFrame.process'
import type ProcessingObserverInterface from '#src/modules/thumbnail/ProcessingObserver.interface'
import ThumbnailGenerator from '#src/modules/thumbnail/Thumbnail.generator'
import ThumbnailService from '#src/modules/thumbnail/Thumbnail.service'

const KILL_GRACE_MS = 5_000
const MAX_UNFINISHED_ATTEMPTS = 3
const SEARCH_SHARE_OF_TIMEOUT = 0.25

export type CreateThumbnailServiceOptions = {
  config: AppConfig
  sourceDir: string
  database: OpenDatabase
  fileSystem: FileSystemInterface
  storage: ThumbnailStorageInterface
  stuck: StuckOperationsTracker
  outages: OutageGuard
  observer: ProcessingObserverInterface
  logger: Logger
}

export const createThumbnailService = ({
  config,
  sourceDir,
  database,
  ...dependencies
}: CreateThumbnailServiceOptions) =>
  new ThumbnailService(
    {
      ...dependencies,
      videos: database.videos,
      attempts: database.attempts,
      source: new SourceFolder(dependencies.fileSystem, sourceDir),
      lock: new ExclusiveLock(),
      generator: new ThumbnailGenerator(
        createFfmpegStarter(config, { maxSearchMs: config.timeoutMs * SEARCH_SHARE_OF_TIMEOUT }),
        dependencies.stuck,
        {
          timeoutMs: config.timeoutMs,
          killGraceMs: KILL_GRACE_MS,
        },
      ),
    },
    { sourceDir, maxUnfinishedAttempts: MAX_UNFINISHED_ATTEMPTS },
  )
