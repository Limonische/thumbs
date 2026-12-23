import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/createConfigFromFlags'
import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import type { CommandContext } from '#src/commands/utils/executeCommand'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatCount } from '#src/commands/utils/formatCount'
import type { ScanFlags } from '#src/commands/utils/options'
import { addOutputOption, addScanOptions, addSourceArgument } from '#src/commands/utils/options'
import { requireRedisUrl } from '#src/config'
import WatchService from '#src/features/scan/WatchService'
import { openDatabase } from '#src/infrastructure/database/openDatabase'
import BullMqProducer from '#src/infrastructure/queue/BullMqProducer'
import { assertRedisAvailable } from '#src/infrastructure/queue/RedisConnection'
import { createDependencies } from '#src/setup/createDependencies'
import { createScan } from '#src/setup/createScan'

type ScanCommandFlags = ConfigFlags & ScanFlags

const scanLibrary = async (source: string | undefined, flags: ScanCommandFlags, context: CommandContext) => {
  const dependencies = await createDependencies(createConfigFromFlags(flags, source), context.watchStuckOperations)
  const { config, sourceDir, sourceFolder, logger } = dependencies
  const { signal } = context
  const redisUrl = requireRedisUrl(config)

  await sourceFolder.assertReadable()
  await assertRedisAvailable(redisUrl)

  const database = await openDatabase(config)
  let producer: BullMqProducer | null = null

  try {
    const { libraryId } = await database.sources.bind(sourceDir, { relocate: flags.relocate })

    producer = new BullMqProducer(redisUrl, { libraryId }, logger)

    const scan = createScan({ ...dependencies, verify: flags.verify, watch: flags.watch, database, producer, signal })

    if (flags.watch) {
      await new WatchService(scan, { intervalMs: config.intervalMs }, logger).watch(signal)

      return ExitCode.SUCCESS
    }

    const { found, queued, unreadablePaths } = await scan()

    process.stdout.write(`Found ${formatCount(found, 'video')}: ${queued} queued, ${found - queued} unchanged\n`)

    return unreadablePaths.length ? ExitCode.PARTIAL : ExitCode.SUCCESS
  } finally {
    await producer?.close()
    await database.connection.close()
  }
}

export const registerScanCommand = (program: Command) => {
  const command = program.command('scan').description('scan a folder and queue its videos for workers')

  addSourceArgument(command)
  addOutputOption(command)
  addScanOptions(command)

  command.action(async (source: string | undefined, flags: ScanCommandFlags) => {
    await executeCommand(context => scanLibrary(source, flags, context))
  })
}
