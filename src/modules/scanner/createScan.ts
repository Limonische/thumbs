import type { Logger } from 'pino'

import type { AppConfig } from '#src/common/App.config'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import type FileSystemInterface from '#src/modules/file-system/FileSystem.interface'
import type JobProducerInterface from '#src/modules/queue/JobProducer.interface'
import ScanService from '#src/modules/scanner/Scan.service'
import VideoScanner from '#src/modules/scanner/Video.scanner'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorage.interface'

const WATCH_SETTLE_MS = 10_000

export type ScanFlags = {
  verify: boolean
  relocate: boolean
  watch: boolean
}

export type CreateScanOptions = {
  config: AppConfig
  sourceDir: string
  flags: ScanFlags
  database: OpenDatabase
  fileSystem: FileSystemInterface
  storage: ThumbnailStorageInterface
  producer: JobProducerInterface
  logger: Logger
  signal: AbortSignal
}

export const createScan = ({
  config,
  sourceDir,
  flags,
  database,
  fileSystem,
  signal,
  ...services
}: CreateScanOptions) => {
  const scanner = new VideoScanner(fileSystem, {
    extensions: config.extensions,
    excludedPaths: [config.dataDir, ...(config.storage.driver === 'local' ? [config.storage.outputDir] : [])],
    settleMs: config.settleMs ?? (flags.watch ? WATCH_SETTLE_MS : 0),
  })
  const scanService = new ScanService({ ...services, scanner, videos: database.videos })

  return async () => {
    const summary = await scanService.scan({ sourceDir, verify: flags.verify, signal })

    services.logger.info(summary, 'Scanned the source folder')

    return summary
  }
}
