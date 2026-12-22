import { once } from 'node:events'

import type { Command } from 'commander'
import type { Logger } from 'pino'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addProcessingOptions, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import type { AppConfig } from '#src/common/App.config'
import { requireRedisUrl, requireSourceDir } from '#src/common/App.config'
import { createLogger } from '#src/common/createLogger'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import { delay } from '#src/common/utils/waiting'
import type { Source } from '#src/modules/database/Database.schema'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import { openDatabase } from '#src/modules/database/openDatabase'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import MetricsObserver from '#src/modules/metrics/Metrics.observer'
import MetricsServer, { CHECK_DEADLINE_MS } from '#src/modules/metrics/Metrics.server'
import BullMqConsumer from '#src/modules/queue/BullMq.consumer'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import { MAX_ATTEMPTS, RETRY_BACKOFF_MS } from '#src/modules/queue/Queue.constant'
import { assertRedisAvailable } from '#src/modules/queue/Redis.connection'
import OutageGuard from '#src/modules/resilience/Outage.guard'
import StuckOperationsTracker, { FILE_SYSTEM_DEADLINE_MS } from '#src/modules/resilience/StuckOperations.tracker'
import { createStorage } from '#src/modules/storage/createStorage'
import { createThumbnailService } from '#src/modules/thumbnail/createThumbnailService'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/Ffmpeg.process'

const FIRST_SCAN_POLL_MS = 1_000

type WorkerServices = {
  config: AppConfig
  redisUrl: string
  source: Source
  database: OpenDatabase
  stuck: StuckOperationsTracker
  logger: Logger
}

const waitForFirstScan = async ({ sources }: OpenDatabase, sourceDir: string, logger: Logger, signal: AbortSignal) => {
  let source = await sources.find(sourceDir)

  if (!source) logger.info({ sourceDir }, 'Waiting for the first scan')

  while (!source) {
    await delay(FIRST_SCAN_POLL_MS, signal)
    source = await sources.find(sourceDir)
  }

  return source
}

const processQueue = async (
  { config, redisUrl, source, database, stuck, logger }: WorkerServices,
  signal: AbortSignal,
) => {
  const { libraryId, path: sourceDir } = source
  const outages = new OutageGuard({ maxWaitMs: Infinity }, logger)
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
    database: () => database.connection.ping(),
    outage: () => outages.assertAvailable(),
    stuck: () => stuck.assertAvailable(),
  })

  try {
    const { process: processJob } = createThumbnailService({
      config,
      sourceDir,
      database,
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

    await assertFfmpegAvailable(config)
    await assertRedisAvailable(redisUrl)

    const database = await openDatabase(config)

    try {
      const source = await waitForFirstScan(database, sourceDir, logger, signal)

      await processQueue({ config, redisUrl, source, database, stuck, logger }, signal)
    } catch (error) {
      if (!(error instanceof InterruptedException)) throw error
    } finally {
      await database.connection.close()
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
