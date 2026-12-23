import { Command } from 'commander'

import { registerMigrateCommand } from '#src/commands/migrate'
import { registerPruneCommand } from '#src/commands/prune'
import { registerRetryFailedCommand } from '#src/commands/retryFailed'
import { registerRunCommand } from '#src/commands/run'
import { registerScanCommand } from '#src/commands/scan'
import { registerStatusCommand } from '#src/commands/status'
import ExitCode from '#src/commands/utils/ExitCode'
import { registerWorkerCommand } from '#src/commands/worker'

export const program = new Command('thumbs')
  .description('Scans a folder for videos and creates thumbnails of them in several sizes')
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
