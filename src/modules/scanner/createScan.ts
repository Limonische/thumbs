import type { Logger } from 'pino'

import type { AppConfig } from '#src/common/config/App.config'
import { WATCH_SETTLE_MS } from '#src/common/constants/Durations.constant'
import type { Catalog } from '#src/modules/catalog/openCatalog'
import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'
import type JobProducerInterface from '#src/modules/queue/interfaces/JobProducer.interface'
import ScanService from '#src/modules/scanner/Scan.service'
import VideoScanner from '#src/modules/scanner/Video.scanner'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'

export type ScanFlags = {
  verify: boolean
  relocate: boolean
  watch: boolean
}

export type CreateScanOptions = {
  config: AppConfig
  sourceDir: string
  flags: ScanFlags
  catalog: Catalog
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
  catalog,
  fileSystem,
  signal,
  ...services
}: CreateScanOptions) => {
  const scanner = new VideoScanner(fileSystem, {
    extensions: config.extensions,
    excludedPaths: [config.dataDir, ...(config.storage.driver === 'local' ? [config.storage.outputDir] : [])],
    settleMs: config.settleMs ?? (flags.watch ? WATCH_SETTLE_MS : 0),
  })
  const scanService = new ScanService({ ...services, scanner, videos: catalog.videos })

  return async () => {
    const summary = await scanService.scan({ sourceDir, verify: flags.verify, signal })

    services.logger.info(summary, 'Scanned the source folder')

    return summary
  }
}
