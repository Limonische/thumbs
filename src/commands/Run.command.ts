import type { Command } from 'commander'

import type { AppConfig } from '#src/common/config/App.config'
import { loadConfig, requireSourceDir } from '#src/common/config/App.config'
import {
  FILE_SYSTEM_DEADLINE_MS,
  OUTAGE_INITIAL_DELAY_MS,
  OUTAGE_MAX_DELAY_MS,
  RETRY_BACKOFF_MS,
  RUN_MAX_OUTAGE_MS,
  SHUTDOWN_DEADLINE_MS,
} from '#src/common/constants/Durations.constant'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import OutageException from '#src/common/exceptions/Outage.exception'
import { createLogger } from '#src/common/logger/createLogger'
import OutageGuard from '#src/common/services/Outage.guard'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { abortable } from '#src/common/utils/abortable'
import type { CommandContext } from '#src/common/utils/runCommand'
import { runCommand } from '#src/common/utils/runCommand'
import type { Catalog } from '#src/modules/catalog/openCatalog'
import { openCatalog } from '#src/modules/catalog/openCatalog'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import MemoryQueue from '#src/modules/queue/Memory.queue'
import type { ProcessJob } from '#src/modules/queue/types/ProcessJob.type'
import ScanService from '#src/modules/scanner/Scan.service'
import type { ScanSummary } from '#src/modules/scanner/types/ScanSummary.type'
import VideoScanner from '#src/modules/scanner/Video.scanner'
import LocalStorage from '#src/modules/storage/Local.storage'
import { createThumbnailProcessor } from '#src/modules/thumbnail/createThumbnailProcessor'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'
import RunSummaryObserver from '#src/modules/thumbnail/RunSummary.observer'

const MAX_ATTEMPTS = 3

type RunFlags = {
  output?: string
  data?: string
  concurrency?: string
  timeout?: string
  verify: boolean
  relocate: boolean
}

type RunOptions = {
  config: AppConfig
  sourceDir: string
  verify: boolean
  catalog: Catalog
}

const formatCount = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

const printSummary = async (
  { found, queued }: ScanSummary,
  { generated, failed }: RunSummaryObserver,
  catalog: Catalog,
) => {
  const { failed: totalFailed } = await catalog.videos.countByStatus()
  const failedEarlier = totalFailed - failed

  process.stdout.write(
    `Found ${formatCount(found, 'video')}: ${generated} generated, ${failed} failed, ${found - queued} unchanged\n`,
  )

  if (failedEarlier > 0) process.stdout.write(`${formatCount(failedEarlier, 'video')} failed earlier\n`)
}

const processLibrary = async (
  { config, sourceDir, verify, catalog }: RunOptions,
  { signal, watchStuckOperations }: CommandContext,
) => {
  const logger = createLogger(config.logLevel)
  const stuck = new StuckOperationsTracker(config.concurrency)
  const fileSystem = new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS)
  const storage = new LocalStorage(config.storage.outputDir)
  const queue = new MemoryQueue({
    concurrency: config.concurrency,
    maxAttempts: MAX_ATTEMPTS,
    backoffMs: RETRY_BACKOFF_MS,
  })
  const observer = new RunSummaryObserver()
  const outages = new OutageGuard(
    { maxWaitMs: RUN_MAX_OUTAGE_MS, initialDelayMs: OUTAGE_INITIAL_DELAY_MS, maxDelayMs: OUTAGE_MAX_DELAY_MS },
    logger,
  )
  const scanner = new VideoScanner(fileSystem, {
    extensions: config.extensions,
    excludedPaths: [config.storage.outputDir, config.dataDir],
    settleMs: 0,
  })

  watchStuckOperations(stuck)

  const processor = createThumbnailProcessor({
    config,
    sourceDir,
    catalog,
    fileSystem,
    storage,
    stuck,
    outages,
    observer,
    logger,
  })
  const outage = new AbortController()
  const stopSignal = AbortSignal.any([signal, outage.signal])

  const processJob: ProcessJob = async (job, context) => {
    try {
      await processor.process(job, context)
    } catch (error) {
      if (!(error instanceof OutageException)) throw error

      outage.abort(error)

      throw new InterruptedException()
    }
  }

  queue.start(processJob)

  try {
    const summary = await new ScanService({
      scanner,
      videos: catalog.videos,
      producer: queue,
      storage,
      logger,
    }).scan({ sourceDir, verify, signal: stopSignal })

    await abortable(queue.waitUntilIdle(), stopSignal)
    await printSummary(summary, observer, catalog)

    return observer.failed || summary.unreadablePaths.length ? ExitCode.PARTIAL : ExitCode.SUCCESS
  } catch (error) {
    throw outage.signal.aborted ? outage.signal.reason : error
  } finally {
    await queue.stop(signal.aborted ? SHUTDOWN_DEADLINE_MS : 0)
  }
}

const createTask = (source: string | undefined, flags: RunFlags) => async (context: CommandContext) => {
  const config = loadConfig(
    {
      SOURCE_DIR: source,
      OUTPUT_DIR: flags.output,
      DATA_DIR: flags.data,
      CONCURRENCY: flags.concurrency,
      TIMEOUT_SECONDS: flags.timeout,
    },
    process.env,
  )
  const sourceDir = requireSourceDir(config)

  await assertFfmpegAvailable(config.ffmpegPath)

  const catalog = await openCatalog(config)

  try {
    await catalog.connection.migrate()
    await catalog.sources.bind(sourceDir, { relocate: flags.relocate })

    return await processLibrary({ config, sourceDir, verify: flags.verify, catalog }, context)
  } finally {
    await catalog.connection.close()
  }
}

export const registerRunCommand = (program: Command) =>
  program
    .command('run')
    .description('scan a folder and generate thumbnails in this process')
    .argument('[source]', 'folder with videos (SOURCE_DIR)')
    .option('-o, --output <folder>', 'where to put thumbnails (OUTPUT_DIR, default ./thumbnails)')
    .option('--data <folder>', 'where to keep the embedded database (DATA_DIR, default ./.thumbs)')
    .option('-c, --concurrency <count>', 'videos to process at once (CONCURRENCY)')
    .option('--timeout <seconds>', 'time limit per video (TIMEOUT_SECONDS, default 120)')
    .option('--verify', 'also restore thumbnails missing from storage', false)
    .option('--relocate', 'accept that the source folder has moved', false)
    .action(async (source: string | undefined, flags: RunFlags) => {
      await runCommand(createTask(source, flags))
    })
