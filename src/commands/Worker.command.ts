import { once } from 'node:events'

import type { Command } from 'commander'
import type { Logger } from 'pino'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addProcessingOptions, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import type { AppConfig } from '#src/common/config/App.config'
import { requireRedisUrl, requireSourceDir } from '#src/common/config/App.config'
import {
  FILE_SYSTEM_DEADLINE_MS,
  INTERRUPT_GRACE_MS,
  OUTAGE_INITIAL_DELAY_MS,
  OUTAGE_MAX_DELAY_MS,
  RETRY_BACKOFF_MS,
} from '#src/common/constants/Durations.constant'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import { createLogger } from '#src/common/logger/createLogger'
import OutageGuard from '#src/common/services/Outage.guard'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { delay } from '#src/common/utils/delay'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import type { Catalog } from '#src/modules/catalog/openCatalog'
import { openCatalog } from '#src/modules/catalog/openCatalog'
import type { Source } from '#src/modules/catalog/types/Source.type'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import MetricsObserver from '#src/modules/metrics/Metrics.observer'
import MetricsServer, { CHECK_DEADLINE_MS } from '#src/modules/metrics/Metrics.server'
import BullMqConsumer from '#src/modules/queue/BullMq.consumer'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import { MAX_ATTEMPTS } from '#src/modules/queue/constants/Queue.constant'
import { assertRedisAvailable } from '#src/modules/queue/Redis.connection'
import { createStorage } from '#src/modules/storage/createStorage'
import { createThumbnailProcessor } from '#src/modules/thumbnail/createThumbnailProcessor'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'

const FIRST_SCAN_POLL_MS = 1_000

type WorkerServices = {
  config: AppConfig
  redisUrl: string
  source: Source
  catalog: Catalog
  stuck: StuckOperationsTracker
  logger: Logger
}

const waitForFirstScan = async ({ sources }: Catalog, sourceDir: string, logger: Logger, signal: AbortSignal) => {
  let source = await sources.find(sourceDir)

  if (!source) logger.info({ sourceDir }, 'Waiting for the first scan')

  while (!source) {
    await delay(FIRST_SCAN_POLL_MS, signal)
    source = await sources.find(sourceDir)
  }

  return source
}

const processQueue = async (
  { config, redisUrl, source, catalog, stuck, logger }: WorkerServices,
  signal: AbortSignal,
) => {
  const { libraryId, path: sourceDir } = source
  const outages = new OutageGuard(
    {
      maxWaitMs: Infinity,
      initialDelayMs: OUTAGE_INITIAL_DELAY_MS,
      maxDelayMs: OUTAGE_MAX_DELAY_MS,
      interruptGraceMs: INTERRUPT_GRACE_MS,
    },
    logger,
  )
  const consumer = new BullMqConsumer(
    redisUrl,
    {
      libraryId,
      concurrency: config.concurrency,
      lockDurationMs: config.jobLockMs,
      stalledIntervalMs: config.jobLockMs,
    },
    logger,
  )
  const producer = new BullMqProducer(
    redisUrl,
    { libraryId, maxAttempts: MAX_ATTEMPTS, backoffMs: RETRY_BACKOFF_MS },
    logger,
  )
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

  try {
    const { process: processJob } = createThumbnailProcessor({
      config,
      sourceDir,
      catalog,
      fileSystem: new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS),
      storage: await createStorage(config, stuck),
      stuck,
      outages,
      observer,
      logger,
    })

    const metricsPort = await metricsServer.start(config.metricsPort)

    consumer.start(processJob)
    logger.info({ sourceDir, concurrency: config.concurrency, metricsPort }, 'Waiting for jobs')

    if (!signal.aborted) await once(signal, 'abort')
  } finally {
    await consumer.stop(config.shutdownMs)
    await Promise.all([metricsServer.stop(), producer.close()])
  }
}

const createTask =
  (sourceArgument: string | undefined, flags: ConfigFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, sourceArgument)
    const sourceDir = requireSourceDir(config)
    const redisUrl = requireRedisUrl(config)
    const logger = createLogger(config.logLevel)
    const stuck = new StuckOperationsTracker(config.concurrency)

    watchStuckOperations(stuck)

    await assertFfmpegAvailable(config.ffmpegPath)
    await assertRedisAvailable(redisUrl, logger)

    const catalog = await openCatalog(config)

    try {
      const source = await waitForFirstScan(catalog, sourceDir, logger, signal)

      await processQueue({ config, redisUrl, source, catalog, stuck, logger }, signal)
    } catch (error) {
      if (!(error instanceof InterruptedException)) throw error
    } finally {
      await catalog.connection.close()
    }

    logger.info('Stopped')

    return ExitCode.SUCCESS
  }

export const registerWorkerCommand = (program: Command) => {
  const command = program.command('worker').description('generate thumbnails for queued videos until stopped')

  addSourceArgument(command)
  addOutputOption(command)
  addProcessingOptions(command)

  command.action(async (source: string | undefined, flags: ConfigFlags) => {
    await runCommand(createTask(source, flags))
  })
}
