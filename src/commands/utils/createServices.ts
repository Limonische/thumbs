import type { Logger } from 'pino'

import type { CommandContext } from '#src/commands/utils/executeCommand'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { readConfig } from '#src/commands/utils/readConfig'
import type { AppConfig } from '#src/common/config'
import { requireSourceDir } from '#src/common/config'
import { createLogger } from '#src/common/createLogger'
import type FileSystemInterface from '#src/modules/file-system/FileSystemInterface'
import NodeFileSystem from '#src/modules/file-system/NodeFileSystem'
import SourceFolder from '#src/modules/file-system/SourceFolder'
import DeadlineFileSystem from '#src/modules/resilience/DeadlineFileSystem'
import DeadlineStorage from '#src/modules/resilience/DeadlineStorage'
import StuckOperationsTracker from '#src/modules/resilience/StuckOperationsTracker'
import { createStorage } from '#src/modules/storage/createStorage'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorageInterface'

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
