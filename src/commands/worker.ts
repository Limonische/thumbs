import { once } from 'node:events'

import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode'
import type { Services } from '#src/commands/utils/createServices'
import { createServices } from '#src/commands/utils/createServices'
import { createThumbnailService } from '#src/commands/utils/createThumbnailService'
import type { CommandContext } from '#src/commands/utils/executeCommand'
import { executeCommand } from '#src/commands/utils/executeCommand'
import { addOutputOption, addProcessingOptions, addSourceArgument } from '#src/commands/utils/options'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { requireRedisUrl } from '#src/common/config'
import InterruptedException from '#src/common/exceptions/InterruptedException'
import { delay } from '#src/common/utils/waiting'
import type { OpenDatabase } from '#src/modules/database/openDatabase'
import { openDatabase } from '#src/modules/database/openDatabase'
import MetricsObserver from '#src/modules/metrics/MetricsObserver'
import MetricsServer from '#src/modules/metrics/MetricsServer'
import BullMqConsumer from '#src/modules/queue/BullMqConsumer'
import BullMqProducer from '#src/modules/queue/BullMqProducer'
import { assertRedisAvailable } from '#src/modules/queue/RedisConnection'
import OutageGuard from '#src/modules/resilience/OutageGuard'
import { assertFfmpegAvailable } from '#src/modules/thumbnail/FfmpegProcess'

const FIRST_SCAN_POLL_MS = 1_000

type WorkerOptions = {
  services: Services
  database: OpenDatabase
  libraryId: string
  redisUrl: string
  signal: AbortSignal
}

const waitForFirstScan = async ({ sources }: OpenDatabase, { sourceDir, logger }: Services, signal: AbortSignal) => {
  let source = await sources.find(sourceDir)

  if (!source) logger.info({ sourceDir }, 'Waiting for the first scan')

  while (!source) {
    await delay(FIRST_SCAN_POLL_MS, signal)
    source = await sources.find(sourceDir)
  }

  return source
}

const processQueue = async ({ services, database, libraryId, redisUrl, signal }: WorkerOptions) => {
  const { config, sourceDir, stuck, logger } = services
  const { concurrency, jobLockMs } = config

  const consumer = new BullMqConsumer(
    redisUrl,
    { libraryId, concurrency, lockDurationMs: jobLockMs, stalledIntervalMs: jobLockMs },
    logger,
  )
  const producer = new BullMqProducer(redisUrl, { libraryId }, logger)
  const observer = new MetricsObserver({ stuck, countWaiting: () => producer.countWaiting() })
  const outages = new OutageGuard({ maxWaitMs: Infinity }, logger)
  const thumbnailService = createThumbnailService({ ...services, database, outages, observer })
  const metricsServer = new MetricsServer(observer, {
    redis: () => consumer.ping(),
    database: () => database.connection.ping(),
    outage: () => outages.assertAvailable(),
    stuck: () => stuck.assertAvailable(),
  })

  try {
    const metricsPort = await metricsServer.start(config.metricsPort)

    consumer.start(thumbnailService.process)
    logger.info({ sourceDir, concurrency, metricsPort }, 'Waiting for jobs')

    if (!signal.aborted) await once(signal, 'abort')
  } finally {
    await consumer.stop(config.shutdownMs)
    await Promise.all([metricsServer.stop(), producer.close()])
  }
}

const work = (source: string | undefined, flags: ConfigFlags) => async (context: CommandContext) => {
  const services = await createServices(source, flags, context)
  const { config, logger } = services
  const { signal } = context
  const redisUrl = requireRedisUrl(config)

  await assertFfmpegAvailable(config)
  await assertRedisAvailable(redisUrl)

  const database = await openDatabase(config)

  try {
    const { libraryId } = await waitForFirstScan(database, services, signal)

    await processQueue({ services, database, libraryId, redisUrl, signal })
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
    await executeCommand(work(source, flags))
  })
}
