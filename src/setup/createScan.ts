import ScanService from '#src/features/scan/ScanService'
import VideoScanner from '#src/features/scan/VideoScanner'
import type { OpenDatabase } from '#src/infrastructure/database/openDatabase'
import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import type { Dependencies } from '#src/setup/createDependencies'

const WATCH_SETTLE_SECONDS = 10

export type CreateScanOptions = Dependencies & {
  verify: boolean
  watch: boolean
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
  verify,
  watch,
  database,
  producer,
  signal,
}: CreateScanOptions) => {
  const settleSeconds = config.settleSeconds ?? (watch ? WATCH_SETTLE_SECONDS : 0)
  const scanner = new VideoScanner(fileSystem, {
    extensions: config.extensions,
    excludedPaths: [config.dataDir, ...(config.storage.driver === 'local' ? [config.storage.outputDir] : [])],
    settleMs: settleSeconds * 1_000,
  })
  const scanService = new ScanService({ scanner, videos: database.videos, producer, storage, logger })

  return async () => {
    const summary = await scanService.scan({ sourceDir, widths: config.widths, verify, signal })

    logger.info(summary, 'Scanned the source folder')

    return summary
  }
}
