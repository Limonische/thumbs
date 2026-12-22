import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import type { ScanFlags } from '#src/commands/utils/createScan'
import { createScan } from '#src/commands/utils/createScan'
import { createServices } from '#src/commands/utils/createServices'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addScanOptions, addSourceArgument } from '#src/commands/utils/readConfig'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import { requireRedisUrl } from '#src/common/App.config'
import { formatCount } from '#src/common/utils/formatCount'
import { openDatabase } from '#src/modules/database/openDatabase'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import { assertRedisAvailable } from '#src/modules/queue/Redis.connection'
import WatchService from '#src/modules/scanner/Watch.service'

type ScanCommandFlags = ConfigFlags & ScanFlags

const scanLibrary = (source: string | undefined, flags: ScanCommandFlags) => async (context: CommandContext) => {
  const services = await createServices(source, flags, context)
  const { config, sourceDir, sourceFolder, logger } = services
  const { signal } = context
  const redisUrl = requireRedisUrl(config)

  await sourceFolder.assertReadable()
  await assertRedisAvailable(redisUrl)

  const database = await openDatabase(config)
  let producer: BullMqProducer | null = null

  try {
    const { libraryId } = await database.sources.bind(sourceDir, { relocate: flags.relocate })

    producer = new BullMqProducer(redisUrl, { libraryId }, logger)

    const scan = createScan({ ...services, flags, database, producer, signal })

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
    await runCommand(scanLibrary(source, flags))
  })
}
