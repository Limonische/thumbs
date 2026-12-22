import { once } from 'node:events'

import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addProcessingOptions, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import { requireRedisUrl, requireSourceDir } from '#src/common/config/App.config'
import {
  FILE_SYSTEM_DEADLINE_MS,
  OUTAGE_INITIAL_DELAY_MS,
  OUTAGE_MAX_DELAY_MS,
} from '#src/common/constants/Durations.constant'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import { createLogger } from '#src/common/logger/createLogger'
import OutageGuard from '#src/common/services/Outage.guard'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import type { CommandContext } from '#src/common/utils/runCommand'
import { runCommand } from '#src/common/utils/runCommand'
import { openCatalog } from '#src/modules/catalog/openCatalog'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import BullMqConsumer from '#src/modules/queue/BullMq.consumer'
import LocalStorage from '#src/modules/storage/Local.storage'
import { createThumbnailProcessor } from '#src/modules/thumbnail/createThumbnailProcessor'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'
import RunSummaryObserver from '#src/modules/thumbnail/RunSummary.observer'

const processJobs =
  (source: string | undefined, flags: ConfigFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, source)
    const sourceDir = requireSourceDir(config)
    const redisUrl = requireRedisUrl(config)

    await assertFfmpegAvailable(config.ffmpegPath)

    const logger = createLogger(config.logLevel)
    const stuck = new StuckOperationsTracker(config.concurrency)
    const observer = new RunSummaryObserver()
    const outages = new OutageGuard(
      { maxWaitMs: Infinity, initialDelayMs: OUTAGE_INITIAL_DELAY_MS, maxDelayMs: OUTAGE_MAX_DELAY_MS },
      logger,
    )
    const catalog = await openCatalog(config)
    const consumer = new BullMqConsumer(
      redisUrl,
      { concurrency: config.concurrency, lockDurationMs: config.jobLockMs, stalledIntervalMs: config.jobLockMs },
      logger,
    )

    watchStuckOperations(stuck)

    try {
      await consumer.ping()
      await catalog.sources.bind(sourceDir, { relocate: false })

      const { process: processJob } = createThumbnailProcessor({
        config,
        sourceDir,
        catalog,
        fileSystem: new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS),
        storage: new LocalStorage(config.storage.outputDir),
        stuck,
        outages,
        observer,
        logger,
      })

      consumer.start(processJob)
      logger.info({ sourceDir, concurrency: config.concurrency }, 'Waiting for jobs')

      if (!signal.aborted) await once(signal, 'abort')

      return ExitCode.SUCCESS
    } finally {
      await consumer.stop(config.shutdownMs)
      await catalog.connection.close()
      logger.info({ generated: observer.generated, failed: observer.failed }, 'Stopped')
    }
  }

export const registerWorkerCommand = (program: Command) => {
  const command = program.command('worker').description('generate thumbnails for queued videos until stopped')

  addSourceArgument(command)
  addOutputOption(command)
  addProcessingOptions(command)

  command.action(async (source: string | undefined, flags: ConfigFlags) => {
    await runCommand(processJobs(source, flags))
  })
}
