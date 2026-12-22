import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addDataOption, addOutputOption, addSourceArgument, readConfig } from '#src/commands/utils/readConfig'
import { requireSourceDir } from '#src/common/config/App.config'
import { FILE_SYSTEM_DEADLINE_MS } from '#src/common/constants/Durations.constant'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import { createLogger } from '#src/common/logger/createLogger'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { formatCount } from '#src/common/utils/formatCount'
import type { CommandContext } from '#src/commands/utils/runCommand'
import { runCommand } from '#src/commands/utils/runCommand'
import { openCatalog } from '#src/modules/catalog/openCatalog'
import PruneService from '#src/modules/catalog/Prune.service'
import type { PruneSummary } from '#src/modules/catalog/types/PruneSummary.type'
import DeadlineFileSystem from '#src/modules/file-system/Deadline.file-system'
import NodeFileSystem from '#src/modules/file-system/Node.file-system'
import SourceFolder from '#src/modules/file-system/Source.folder'
import { createStorage } from '#src/modules/storage/createStorage'

type PruneFlags = ConfigFlags & {
  apply: boolean
  force: boolean
}

const formatPreview = ({ removable }: PruneSummary) => {
  if (!removable.length) return 'Nothing to remove'

  return [
    `${formatCount(removable.length, 'thumbnail')} can be removed:`,
    ...removable.map(path => `  ${path}`),
    'Run the command again with --apply to remove them',
  ].join('\n')
}

const formatBlock = ({ missing, total }: PruneSummary) =>
  `${missing} of ${formatCount(total, 'video')} are missing, which looks like a disconnected drive. ` +
  'Nothing was removed. Add --force if the videos are really gone'

const formatStoredElsewhere = (storedElsewhere: string[]) =>
  [...new Set(storedElsewhere)].map(location => {
    const count = storedElsewhere.filter(other => other === location).length

    return (
      `Kept ${formatCount(count, 'thumbnail')} stored in ${location}. ` +
      `Run the command again with that storage to remove ${count === 1 ? 'it' : 'them'}\n`
    )
  })

const report = (summary: PruneSummary, apply: boolean) => {
  if (!apply) process.stdout.write(`${formatPreview(summary)}\n`)

  process.stderr.write(formatStoredElsewhere(summary.storedElsewhere).join(''))

  if (summary.isBlocked) {
    process.stderr.write(`${formatBlock(summary)}\n`)

    return ExitCode.UNABLE
  }

  if (apply) process.stdout.write(`Removed ${formatCount(summary.removed, 'thumbnail')}\n`)

  return summary.failed || summary.storedElsewhere.length ? ExitCode.PARTIAL : ExitCode.SUCCESS
}

const prune =
  (source: string | undefined, flags: PruneFlags) =>
  async ({ signal, watchStuckOperations }: CommandContext) => {
    const config = readConfig(flags, source)
    const sourceDir = requireSourceDir(config)
    const stuck = new StuckOperationsTracker(config.concurrency)
    const fileSystem = new DeadlineFileSystem(new NodeFileSystem(), stuck, FILE_SYSTEM_DEADLINE_MS)
    const { videos, sources, connection } = await openCatalog(config, { mustExist: true })

    watchStuckOperations(stuck)

    try {
      await sources.find(sourceDir)

      const pruneService = new PruneService({
        videos,
        storage: await createStorage(config, stuck),
        fileSystem,
        sourceFolder: new SourceFolder(fileSystem, sourceDir),
        logger: createLogger(config.logLevel),
      })

      return report(
        await pruneService.prune({ sourceDir, apply: flags.apply, force: flags.force, signal }),
        flags.apply,
      )
    } finally {
      await connection.close()
    }
  }

export const registerPruneCommand = (program: Command) => {
  const command = program
    .command('prune')
    .description('list or remove thumbnails of videos that have been gone for more than 7 days')

  addSourceArgument(command)
  addOutputOption(command)
  addDataOption(command)

  command
    .option('--apply', 'remove the thumbnails instead of listing them', false)
    .option('--force', 'remove them even if a large part of the videos is missing', false)
    .action(async (source: string | undefined, flags: PruneFlags) => {
      await runCommand(prune(source, flags))
    })
}
