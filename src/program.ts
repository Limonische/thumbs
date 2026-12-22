import { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode'
import { registerMigrateCommand } from '#src/commands/migrate'
import { registerPruneCommand } from '#src/commands/prune'
import { registerRetryFailedCommand } from '#src/commands/retryFailed'
import { registerRunCommand } from '#src/commands/run'
import { registerScanCommand } from '#src/commands/scan'
import { registerStatusCommand } from '#src/commands/status'
import { registerWorkerCommand } from '#src/commands/worker'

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
