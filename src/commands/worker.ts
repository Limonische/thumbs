import { once } from 'node:events'

import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/createConfigFromFlags'
import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import type { CommandContext } from '#src/commands/utils/executeCommand'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { addOutputOption, addProcessingOptions, addSourceArgument } from '#src/commands/utils/options'
import { requireRedisUrl } from '#src/config'
import { assertFfmpegAvailable } from '#src/features/thumbnail/FfmpegProcess'
import type { OpenDatabase } from '#src/infrastructure/database/openDatabase'
import { openDatabase } from '#src/infrastructure/database/openDatabase'
import MetricsObserver from '#src/infrastructure/metrics/MetricsObserver'
import MetricsServer from '#src/infrastructure/metrics/MetricsServer'
import BullMqConsumer from '#src/infrastructure/queue/BullMqConsumer'
import BullMqProducer from '#src/infrastructure/queue/BullMqProducer'
import { assertRedisAvailable } from '#src/infrastructure/queue/RedisConnection'
import type { Dependencies } from '#src/setup/createDependencies'
import { createDependencies } from '#src/setup/createDependencies'
import { createThumbnailService } from '#src/setup/createThumbnailService'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import OutageGuard from '#src/shared/resilience/OutageGuard'
import { delay } from '#src/shared/utils/waiting'

const FIRST_SCAN_POLL_MS = 1_000

type WorkerOptions = {
  dependencies: Dependencies
  database: OpenDatabase
  outages: OutageGuard
  libraryId: string
  redisUrl: string
  signal: AbortSignal
}

const waitForFirstScan = async (
  { sources }: OpenDatabase,
  { sourceDir, logger }: Dependencies,
  outages: OutageGuard,
  signal: AbortSignal,
) => {
  let source = await sources.find(sourceDir)

  if (!source) logger.info({ sourceDir }, 'Waiting for the first scan')

  while (!source) {
    await delay(FIRST_SCAN_POLL_MS, signal)
    source = await outages.run(() => sources.find(sourceDir), signal)
  }

  return source
}

const processQueue = async ({ dependencies, database, outages, libraryId, redisUrl, signal }: WorkerOptions) => {
  const { config, sourceDir, stuck, logger } = dependencies
  const { concurrency, jobLockMs } = config

  const consumer = new BullMqConsumer(
    redisUrl,
    { libraryId, concurrency, lockDurationMs: jobLockMs, stalledIntervalMs: jobLockMs },
    logger,
  )
  const producer = new BullMqProducer(redisUrl, { libraryId }, logger)
  const observer = new MetricsObserver({ stuck, countWaiting: () => producer.countWaiting() })
  const thumbnailService = createThumbnailService({ ...dependencies, database, outages, observer })
  const metricsServer = new MetricsServer(observer, {
    redis: () => consumer.ping(),
    database: () => database.connection.ping(),
    outage: () => outages.assertAvailable(),
    stuck: () => stuck.assertAvailable(),
  })

  try {
    const metricsPort = await metricsServer.start(config.metricsPort)

    consumer.start((job, context) => thumbnailService.process(job, context))
    logger.info({ sourceDir, concurrency, metricsPort }, 'Waiting for jobs')

    if (!signal.aborted) await once(signal, 'abort')
  } finally {
    await consumer.stop(config.shutdownMs)
    await Promise.all([metricsServer.stop(), producer.close()])
  }
}

const work = async (source: string | undefined, flags: ConfigFlags, context: CommandContext) => {
  const dependencies = await createDependencies(createConfigFromFlags(flags, source), context.watchStuckOperations)
  const { config, logger } = dependencies
  const { signal } = context
  const redisUrl = requireRedisUrl(config)

  await assertFfmpegAvailable(config)
  await assertRedisAvailable(redisUrl)

  const database = await openDatabase(config)
  const outages = new OutageGuard({ maxWaitMs: Infinity }, logger)

  try {
    const { libraryId } = await waitForFirstScan(database, dependencies, outages, signal)

    await processQueue({ dependencies, database, outages, libraryId, redisUrl, signal })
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
    await executeCommand(context => work(source, flags, context))
  })
}
