import type { Services } from '#src/commands/utils/createServices'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import type JobProducerInterface from '#src/modules/queue/JobProducer.interface'
import ScanService from '#src/modules/scanner/Scan.service'
import VideoScanner from '#src/modules/scanner/Video.scanner'

const WATCH_SETTLE_MS = 10_000

export type ScanFlags = {
  verify: boolean
  relocate: boolean
  watch: boolean
}

export type CreateScanOptions = Services & {
  flags: ScanFlags
  database: OpenDatabase
  producer: JobProducerInterface
  signal: AbortSignal
}

export const createScan = ({
  config,
  sourceDir,
  fileSystem,
  storage,
  logger,
  flags,
  database,
  producer,
  signal,
}: CreateScanOptions) => {
  const scanner = new VideoScanner(fileSystem, {
    extensions: config.extensions,
    excludedPaths: [config.dataDir, ...(config.storage.driver === 'local' ? [config.storage.outputDir] : [])],
    settleMs: config.settleMs ?? (flags.watch ? WATCH_SETTLE_MS : 0),
  })
  const scanService = new ScanService({ scanner, videos: database.videos, producer, storage, logger })

  return async () => {
    const summary = await scanService.scan({ sourceDir, verify: flags.verify, signal })

    logger.info(summary, 'Scanned the source folder')

    return summary
  }
}
