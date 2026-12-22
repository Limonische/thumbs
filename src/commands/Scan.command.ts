import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addScanOptions, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import { requireRedisUrl, requireSourceDir } from '#src/common/App.config'
import { createLogger } from '#src/common/createLogger'
import { formatCount } from '#src/common/utils/formatCount'
import { openDatabase } from '#src/modules/database/openDatabase'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import SourceFolder from '#src/modules/file-system/Source.folder'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import { MAX_ATTEMPTS, RETRY_BACKOFF_MS } from '#src/modules/queue/Queue.constant'
import { assertRedisAvailable } from '#src/modules/queue/Redis.connection'
import StuckOperationsTracker, { FILE_SYSTEM_DEADLINE_MS } from '#src/modules/resilience/StuckOperations.tracker'
import type { ScanFlags } from '#src/modules/scanner/createScan'
import { createScan } from '#src/modules/scanner/createScan'
import WatchService from '#src/modules/scanner/Watch.service'
import { createStorage } from '#src/modules/storage/createStorage'

const scanLibrary =
  (source: string | undefined, flags: ConfigFlags & ScanFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, source)
    const sourceDir = requireSourceDir(config)
    const redisUrl = requireRedisUrl(config)
    const logger = createLogger(config.logLevel)
    const stuck = new StuckOperationsTracker(config.concurrency)
    const fileSystem = new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS)

    watchStuckOperations(stuck)

    await new SourceFolder(fileSystem, sourceDir).assertReadable()
    await assertRedisAvailable(redisUrl)

    const database = await openDatabase(config)
    let producer: BullMqProducer | null = null

    try {
      const { libraryId } = await database.sources.bind(sourceDir, { relocate: flags.relocate })

      producer = new BullMqProducer(
        redisUrl,
        { libraryId, maxAttempts: MAX_ATTEMPTS, backoffMs: RETRY_BACKOFF_MS },
        logger,
      )

      const scan = createScan({
        config,
        sourceDir,
        flags,
        database,
        fileSystem,
        storage: await createStorage(config, stuck),
        producer,
        logger,
        signal,
      })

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

  command.action(async (source: string | undefined, flags: ConfigFlags & ScanFlags) => {
    await runCommand(scanLibrary(source, flags))
  })
}
