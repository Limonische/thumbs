import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import RunSummaryObserver from '#src/commands/RunSummary.observer'
import type { ScanFlags } from '#src/commands/utils/createScan'
import { createScan } from '#src/commands/utils/createScan'
import type { Services } from '#src/commands/utils/createServices'
import { createServices } from '#src/commands/utils/createServices'
import { createThumbnailService } from '#src/commands/utils/createThumbnailService'
import {
  addDataOption,
  addOutputOption,
  addProcessingOptions,
  addScanOptions,
  addSourceArgument,
} from '#src/commands/utils/options'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import { formatCount } from '#src/common/utils/formatCount'
import { abortable } from '#src/common/utils/waiting'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import { openDatabase } from '#src/modules/database/openDatabase'
import MemoryQueue from '#src/modules/queue/Memory.queue'
import OutageGuard from '#src/modules/resilience/Outage.guard'
import OutageTimeoutException from '#src/modules/resilience/OutageTimeout.exception'
import type { ScanSummary } from '#src/modules/scanner/Scan.service'
import WatchService from '#src/modules/scanner/Watch.service'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'

type RunFlags = ConfigFlags & ScanFlags

type RunOptions = {
  services: Services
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

const processLibrary = async ({ services, database, flags, signal }: RunOptions) => {
  const { config, logger } = services
  const outage = new AbortController()
  const stopSignal = AbortSignal.any([signal, outage.signal])

  const queue = new MemoryQueue({ concurrency: config.concurrency })
  const observer = new RunSummaryObserver()
  const outages = new OutageGuard({ maxWaitMs: flags.watch ? Infinity : config.maxOutageMs }, logger)
  const thumbnailService = createThumbnailService({ ...services, database, outages, observer })
  const scan = createScan({ ...services, flags, database, producer: queue, signal: stopSignal })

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
  const services = await createServices(source, flags, context)
  const { config, sourceDir, sourceFolder } = services

  await assertFfmpegAvailable(config)
  await sourceFolder.assertReadable()

  const database = await openDatabase(config)

  try {
    if (config.databaseUrl) await database.connection.migrate()

    await database.sources.bind(sourceDir, { relocate: flags.relocate })

    return await processLibrary({ services, database, flags, signal: context.signal })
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
    await runCommand(run(source, flags))
  })
}
