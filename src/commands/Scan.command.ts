import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addOutputOption, addScanOptions, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import { requireRedisUrl, requireSourceDir } from '#src/common/config/App.config'
import { FILE_SYSTEM_DEADLINE_MS, RETRY_BACKOFF_MS } from '#src/common/constants/Durations.constant'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import { createLogger } from '#src/common/logger/createLogger'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { formatCount } from '#src/common/utils/formatCount'
import type { CommandContext } from '#src/common/utils/runCommand'
import { runCommand } from '#src/common/utils/runCommand'
import { openCatalog } from '#src/modules/catalog/openCatalog'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import BullMqProducer from '#src/modules/queue/BullMq.producer'
import { MAX_ATTEMPTS } from '#src/modules/queue/constants/Queue.constant'
import type { ScanFlags } from '#src/modules/scanner/createScan'
import { createScan } from '#src/modules/scanner/createScan'
import WatchService from '#src/modules/scanner/Watch.service'
import LocalStorage from '#src/modules/storage/Local.storage'

const scanLibrary =
  (source: string | undefined, flags: ConfigFlags & ScanFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, source)
    const sourceDir = requireSourceDir(config)
    const redisUrl = requireRedisUrl(config)
    const logger = createLogger(config.logLevel)
    const stuck = new StuckOperationsTracker(config.concurrency)
    const catalog = await openCatalog(config)
    const producer = new BullMqProducer(redisUrl, { maxAttempts: MAX_ATTEMPTS, backoffMs: RETRY_BACKOFF_MS }, logger)

    watchStuckOperations(stuck)

    try {
      await producer.ping()
      await catalog.sources.bind(sourceDir, { relocate: flags.relocate })

      const scan = createScan({
        config,
        sourceDir,
        flags,
        catalog,
        fileSystem: new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS),
        storage: new LocalStorage(config.storage.outputDir),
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
      await producer.close()
      await catalog.connection.close()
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
