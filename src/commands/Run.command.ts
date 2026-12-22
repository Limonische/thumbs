import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import RunSummaryObserver from '#src/commands/RunSummary.observer'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import {
  addDataOption,
  addOutputOption,
  addProcessingOptions,
  addScanOptions,
  addSourceArgument,
  readConfig,
} from '#src/commands/utils/readConfig'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import type { AppConfig } from '#src/common/App.config'
import { requireSourceDir } from '#src/common/App.config'
import { createLogger } from '#src/common/createLogger'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import { formatCount } from '#src/common/utils/formatCount'
import { abortable } from '#src/common/utils/waiting'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import { openDatabase } from '#src/modules/database/openDatabase'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import type FileSystemInterface from '#src/modules/file-system/FileSystem.interface'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import SourceFolder from '#src/modules/file-system/Source.folder'
import type { ProcessJob } from '#src/modules/queue/JobConsumer.interface'
import MemoryQueue from '#src/modules/queue/Memory.queue'
import { MAX_ATTEMPTS, RETRY_BACKOFF_MS } from '#src/modules/queue/Queue.constant'
import OutageGuard from '#src/modules/resilience/Outage.guard'
import OutageTimeoutException from '#src/modules/resilience/OutageTimeout.exception'
import StuckOperationsTracker, { FILE_SYSTEM_DEADLINE_MS } from '#src/modules/resilience/StuckOperations.tracker'
import type { ScanFlags } from '#src/modules/scanner/createScan'
import { createScan } from '#src/modules/scanner/createScan'
import type { ScanSummary } from '#src/modules/scanner/Scan.service'
import WatchService from '#src/modules/scanner/Watch.service'
import { createStorage } from '#src/modules/storage/createStorage'
import { createThumbnailService } from '#src/modules/thumbnail/createThumbnailService'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'

type RunFlags = ConfigFlags & ScanFlags

type RunOptions = {
  config: AppConfig
  sourceDir: string
  flags: RunFlags
  database: OpenDatabase
  fileSystem: FileSystemInterface
  stuck: StuckOperationsTracker
}

const printSummary = async (
  { found, queued }: ScanSummary,
  { generated, failed }: RunSummaryObserver,
  database: OpenDatabase,
) => {
  const { failed: totalFailed } = await database.videos.countByStatus()
  const failedEarlier = totalFailed - failed

  process.stdout.write(
    `Found ${formatCount(found, 'video')}: ${generated} generated, ${failed} failed, ${found - queued} unchanged\n`,
  )

  if (failedEarlier > 0) process.stdout.write(`${formatCount(failedEarlier, 'video')} failed earlier\n`)
}

const processLibrary = async (
  { config, sourceDir, flags, database, fileSystem, stuck }: RunOptions,
  signal: AbortSignal,
) => {
  const logger = createLogger(config.logLevel)
  const storage = await createStorage(config, stuck)
  const queue = new MemoryQueue({
    concurrency: config.concurrency,
    maxAttempts: MAX_ATTEMPTS,
    backoffMs: RETRY_BACKOFF_MS,
  })
  const observer = new RunSummaryObserver()
  const outages = new OutageGuard({ maxWaitMs: flags.watch ? Infinity : config.maxOutageMs }, logger)

  const thumbnailService = createThumbnailService({
    config,
    sourceDir,
    database,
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
      await thumbnailService.process(job, context)
    } catch (error) {
      if (!(error instanceof OutageTimeoutException)) throw error

      outage.abort(error)

      throw new InterruptedException()
    }
  }

  const scan = createScan({
    config,
    sourceDir,
    flags,
    database,
    fileSystem,
    storage,
    producer: queue,
    logger,
    signal: stopSignal,
  })

  queue.start(processJob)

  try {
    if (flags.watch) {
      await new WatchService(scan, { intervalMs: config.intervalMs }, logger).watch(stopSignal)

      return ExitCode.SUCCESS
    }

    const summary = await scan()

    await abortable(queue.waitUntilIdle(), stopSignal)
    await printSummary(summary, observer, database)

    return observer.failed || summary.unreadablePaths.length ? ExitCode.PARTIAL : ExitCode.SUCCESS
  } catch (error) {
    throw outage.signal.aborted ? outage.signal.reason : error
  } finally {
    await queue.stop(signal.aborted ? config.shutdownMs : 0)
  }
}

const createTask =
  (source: string | undefined, flags: RunFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, source)
    const sourceDir = requireSourceDir(config)
    const stuck = new StuckOperationsTracker(config.concurrency)
    const fileSystem = new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS)

    watchStuckOperations(stuck)

    await assertFfmpegAvailable(config)
    await new SourceFolder(fileSystem, sourceDir).assertReadable()

    const database = await openDatabase(config)

    try {
      await database.connection.migrate()
      await database.sources.bind(sourceDir, { relocate: flags.relocate })

      return await processLibrary({ config, sourceDir, flags, database, fileSystem, stuck }, signal)
    } finally {
      await database.connection.close()
    }
  }

export const registerRunCommand = (program: Command) => {
  const command = program.command('run').description('scan a folder and generate thumbnails in this process')

  addSourceArgument(command)
  addOutputOption(command)
  addDataOption(command)
  addProcessingOptions(command)
  addScanOptions(command)

  command.action(async (source: string | undefined, flags: RunFlags) => {
    await runCommand(createTask(source, flags))
  })
}
