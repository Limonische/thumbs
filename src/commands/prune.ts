import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/createConfigFromFlags'
import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import type { CommandContext } from '#src/commands/utils/executeCommand'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatCount } from '#src/commands/utils/formatCount'
import { addDataOption, addOutputOption, addSourceArgument } from '#src/commands/utils/options'
import type { PruneSummary } from '#src/features/prune/PruneService'
import PruneService from '#src/features/prune/PruneService'
import { openDatabase } from '#src/infrastructure/database/openDatabase'
import { createDependencies } from '#src/setup/createDependencies'

type PruneFlags = ConfigFlags & {
  apply: boolean
  force: boolean
}

const formatPreview = ({ removable }: PruneSummary) => {
  if (!removable.length) return 'Nothing to remove'

  return [
    `The thumbnails of ${formatCount(removable.length, 'video')} can be removed:`,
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
      `Kept the thumbnails of ${formatCount(count, 'video')} in ${location}. ` +
      'Run the command again with that storage to remove them\n'
    )
  })

const report = (summary: PruneSummary, apply: boolean) => {
  if (!apply) process.stdout.write(`${formatPreview(summary)}\n`)

  process.stderr.write(formatStoredElsewhere(summary.storedElsewhere).join(''))

  if (summary.isBlocked) {
    process.stderr.write(`${formatBlock(summary)}\n`)

    return ExitCode.UNABLE
  }

  if (apply) process.stdout.write(`Removed the thumbnails of ${formatCount(summary.removed, 'video')}\n`)

  return summary.failed || summary.storedElsewhere.length ? ExitCode.PARTIAL : ExitCode.SUCCESS
}

const prune = (source: string | undefined, flags: PruneFlags) => async (context: CommandContext) => {
  const { config, sourceDir, ...dependencies } = await createDependencies(
    createConfigFromFlags(flags, source),
    context.watchStuckOperations,
  )
  const { videos, sources, connection } = await openDatabase(config, { mustExist: true })

  try {
    await sources.find(sourceDir)

    const pruneService = new PruneService({ ...dependencies, videos })
    const { apply, force } = flags

    return report(
      await pruneService.prune({ sourceDir, widths: config.widths, apply, force, signal: context.signal }),
      apply,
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
      await executeCommand(prune(source, flags))
    })
}
