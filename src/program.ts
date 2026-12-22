import { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import { registerMigrateCommand } from '#src/commands/Migrate.command'
import { registerPruneCommand } from '#src/commands/Prune.command'
import { registerRetryFailedCommand } from '#src/commands/RetryFailed.command'
import { registerRunCommand } from '#src/commands/Run.command'
import { registerScanCommand } from '#src/commands/Scan.command'
import { registerStatusCommand } from '#src/commands/Status.command'
import { registerWorkerCommand } from '#src/commands/Worker.command'

export const program = new Command('thumbs')
  .description('Scans a folder for videos and generates a thumbnail for each')
  .exitOverride(({ exitCode }) => {
    process.exit(exitCode ? ExitCode.UNABLE : ExitCode.SUCCESS)
  })

registerRunCommand(program)
registerScanCommand(program)
registerWorkerCommand(program)
registerMigrateCommand(program)
registerStatusCommand(program)
registerRetryFailedCommand(program)
registerPruneCommand(program)
