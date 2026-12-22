import type { Logger } from 'pino'

import type { AppConfig } from '#src/common/App.config'
import ExclusiveLock from '#src/common/services/Exclusive.lock'
import type OutageGuard from '#src/common/services/Outage.guard'
import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import type { Catalog } from '#src/modules/catalog/openCatalog'
import type FileSystemInterface from '#src/modules/file-system/FileSystem.interface'
import SourceFolder from '#src/modules/file-system/Source.folder'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorage.interface'
import type ProcessingObserverInterface from '#src/modules/thumbnail/ProcessingObserver.interface'
import ThumbnailGenerator from '#src/modules/thumbnail/Thumbnail.generator'
import { createFfmpegStarter } from '#src/modules/thumbnail/Thumbnail.process'
import ThumbnailProcessor from '#src/modules/thumbnail/Thumbnail.processor'

const KILL_GRACE_MS = 5_000
const MAX_UNFINISHED_ATTEMPTS = 3
const SEARCH_SHARE_OF_TIMEOUT = 0.25

export type CreateProcessorOptions = {
  config: AppConfig
  sourceDir: string
  catalog: Catalog
  fileSystem: FileSystemInterface
  storage: ThumbnailStorageInterface
  stuck: StuckOperationsTracker
  outages: OutageGuard
  observer: ProcessingObserverInterface
  logger: Logger
}

export const createThumbnailProcessor = ({ config, sourceDir, catalog, ...dependencies }: CreateProcessorOptions) =>
  new ThumbnailProcessor(
    {
      ...dependencies,
      videos: catalog.videos,
      attempts: catalog.attempts,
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
