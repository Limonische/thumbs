import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/createConfigFromFlags'
import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import type { CommandContext } from '#src/commands/utils/executeCommand'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatCount } from '#src/commands/utils/formatCount'
import type { ScanFlags } from '#src/commands/utils/options'
import {
  addDataOption,
  addOutputOption,
  addProcessingOptions,
  addScanOptions,
  addSourceArgument,
} from '#src/commands/utils/options'
import RunSummaryObserver from '#src/commands/utils/RunSummaryObserver'
import type { ScanSummary } from '#src/features/scan/ScanService'
import WatchService from '#src/features/scan/WatchService'
import { assertFfmpegAvailable } from '#src/features/thumbnail/FfmpegProcess'
import type { OpenDatabase } from '#src/infrastructure/database/openDatabase'
import { openDatabase } from '#src/infrastructure/database/openDatabase'
import MemoryQueue from '#src/infrastructure/queue/MemoryQueue'
import type { Dependencies } from '#src/setup/createDependencies'
import { createDependencies } from '#src/setup/createDependencies'
import { createScan } from '#src/setup/createScan'
import { createThumbnailService } from '#src/setup/createThumbnailService'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import OutageGuard from '#src/shared/resilience/OutageGuard'
import OutageTimeoutException from '#src/shared/resilience/OutageTimeoutException'
import { abortable } from '#src/shared/utils/waiting'

type RunFlags = ConfigFlags & ScanFlags

type RunOptions = {
  dependencies: Dependencies
  database: OpenDatabase
  flags: RunFlags
  signal: AbortSignal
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

const processLibrary = async ({ dependencies, database, flags, signal }: RunOptions) => {
  const { config, logger } = dependencies
  const outage = new AbortController()
  const stopSignal = AbortSignal.any([signal, outage.signal])

  const queue = new MemoryQueue({ concurrency: config.concurrency })
  const observer = new RunSummaryObserver()
  const outages = new OutageGuard({ maxWaitMs: flags.watch ? Infinity : config.maxOutageMs }, logger)
  const thumbnailService = createThumbnailService({ ...dependencies, database, outages, observer })
  const scan = createScan({
    ...dependencies,
    verify: flags.verify,
    watch: flags.watch,
    database,
    producer: queue,
    signal: stopSignal,
  })

  queue.start(async (job, context) => {
    try {
      await thumbnailService.process(job, context)
    } catch (error) {
      if (!(error instanceof OutageTimeoutException)) throw error

      outage.abort(error)

      throw new InterruptedException()
    }
  })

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

const run = (source: string | undefined, flags: RunFlags) => async (context: CommandContext) => {
  const dependencies = await createDependencies(createConfigFromFlags(flags, source), context.watchStuckOperations)
  const { config, sourceDir, sourceFolder } = dependencies

  await assertFfmpegAvailable(config)
  await sourceFolder.assertReadable()

  const database = await openDatabase(config)

  try {
    if (config.databaseUrl) await database.connection.migrate()

    await database.sources.bind(sourceDir, { relocate: flags.relocate })

    return await processLibrary({ dependencies, database, flags, signal: context.signal })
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
    await executeCommand(run(source, flags))
  })
}
