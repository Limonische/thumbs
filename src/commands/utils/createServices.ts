import type { Logger } from 'pino'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { readConfig } from '#src/commands/utils/readConfig'
import type { CommandContext } from '#src/commands/utils/runCommand'
import type { AppConfig } from '#src/common/App.config'
import { requireSourceDir } from '#src/common/App.config'
import { createLogger } from '#src/common/createLogger'
import type FileSystemInterface from '#src/modules/file-system/FileSystem.interface'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import SourceFolder from '#src/modules/file-system/Source.folder'
import DeadlineFileSystem from '#src/modules/resilience/Deadline.file-system'
import DeadlineStorage from '#src/modules/resilience/Deadline.storage'
import StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'
import { createStorage } from '#src/modules/storage/createStorage'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorage.interface'

const FILE_SYSTEM_DEADLINE_MS = 30_000

export type Services = {
  config: AppConfig
  sourceDir: string
  sourceFolder: SourceFolder
  fileSystem: FileSystemInterface
  storage: ThumbnailStorageInterface
  stuck: StuckOperationsTracker
  logger: Logger
}

export const createServices = async (
  source: string | undefined,
  flags: ConfigFlags,
  { watchStuckOperations }: CommandContext,
): Promise<Services> => {
  const config = readConfig(flags, source)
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
