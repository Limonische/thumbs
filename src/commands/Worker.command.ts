import { once } from 'node:events'

import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addProcessingOptions, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import { requireRedisUrl, requireSourceDir } from '#src/common/config/App.config'
import {
  FILE_SYSTEM_DEADLINE_MS,
  OUTAGE_INITIAL_DELAY_MS,
  OUTAGE_MAX_DELAY_MS,
  RETRY_BACKOFF_MS,
} from '#src/common/constants/Durations.constant'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import { createLogger } from '#src/common/logger/createLogger'
import OutageGuard from '#src/common/services/Outage.guard'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import { openCatalog } from '#src/modules/catalog/openCatalog'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import MetricsObserver from '#src/modules/metrics/Metrics.observer'
import MetricsServer, { CHECK_DEADLINE_MS } from '#src/modules/metrics/Metrics.server'
import BullMqConsumer from '#src/modules/queue/BullMq.consumer'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import { MAX_ATTEMPTS } from '#src/modules/queue/constants/Queue.constant'
import { createStorage } from '#src/modules/storage/createStorage'
import { createThumbnailProcessor } from '#src/modules/thumbnail/createThumbnailProcessor'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'

const processJobs =
  (source: string | undefined, flags: ConfigFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, source)
    const sourceDir = requireSourceDir(config)
    const redisUrl = requireRedisUrl(config)

    await assertFfmpegAvailable(config.ffmpegPath)

    const logger = createLogger(config.logLevel)
    const stuck = new StuckOperationsTracker(config.concurrency)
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

    const producer = new BullMqProducer(redisUrl, { maxAttempts: MAX_ATTEMPTS, backoffMs: RETRY_BACKOFF_MS }, logger)
    const observer = new MetricsObserver({
      stuck,
      countWaiting: () => producer.countWaiting(),
      deadlineMs: CHECK_DEADLINE_MS,
    })
    const metricsServer = new MetricsServer(observer, {
      redis: () => consumer.ping(),
      database: () => catalog.connection.ping(),
      outage: () => outages.assertAvailable(),
      stuck: () => stuck.assertAvailable(),
    })

    watchStuckOperations(stuck)

    try {
      await consumer.ping()
      await catalog.sources.bind(sourceDir, { relocate: false })

      const { process: processJob } = createThumbnailProcessor({
        config,
        sourceDir,
        catalog,
        fileSystem: new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS),
        storage: await createStorage(config),
        stuck,
        outages,
        observer,
        logger,
      })

      const metricsPort = await metricsServer.start(config.metricsPort)

      consumer.start(processJob)
      logger.info({ sourceDir, concurrency: config.concurrency, metricsPort }, 'Waiting for jobs')

      if (!signal.aborted) await once(signal, 'abort')

      return ExitCode.SUCCESS
    } finally {
      await consumer.stop(config.shutdownMs)
      await Promise.all([metricsServer.stop(), producer.close(), catalog.connection.close()])
      logger.info('Stopped')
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
