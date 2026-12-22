import type { Logger } from 'pino'

import type { AppConfig } from '#src/config'
import { requireSourceDir } from '#src/config'
import DeadlineFileSystem from '#src/infrastructure/filesystem/DeadlineFileSystem'
import type FileSystemInterface from '#src/infrastructure/filesystem/FileSystemInterface'
import NodeFileSystem from '#src/infrastructure/filesystem/NodeFileSystem'
import SourceFolder from '#src/infrastructure/filesystem/SourceFolder'
import { createStorage } from '#src/infrastructure/storage/createStorage'
import DeadlineStorage from '#src/infrastructure/storage/DeadlineStorage'
import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'
import { createLogger } from '#src/setup/createLogger'
import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'

const FILE_SYSTEM_DEADLINE_MS = 30_000

export type Dependencies = {
  config: AppConfig
  sourceDir: string
  sourceFolder: SourceFolder
  fileSystem: FileSystemInterface
  storage: ThumbnailStorageInterface
  stuck: StuckOperationsTracker
  logger: Logger
}

export const createDependencies = async (
  config: AppConfig,
  watchStuckOperations: (stuck: StuckOperationsTracker) => void,
): Promise<Dependencies> => {
  const sourceDir = requireSourceDir(config)
  const stuck = new StuckOperationsTracker(config.concurrency)
  const fileSystem = new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS)
  const storage = await createStorage(config)

  watchStuckOperations(stuck)

  return {
    config,
    sourceDir,
    sourceFolder: new SourceFolder(fileSystem, sourceDir),
    fileSystem,
    storage: config.storage.driver === 'local' ? new DeadlineStorage(storage, stuck, FILE_SYSTEM_DEADLINE_MS) : storage,
    stuck,
    logger: createLogger(config.logLevel),
  }
}
