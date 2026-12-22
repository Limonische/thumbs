import { Command } from 'commander'

import { registerRetryFailedCommand } from '#src/commands/RetryFailed.command'
import { registerRunCommand } from '#src/commands/Run.command'
import { registerStatusCommand } from '#src/commands/Status.command'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'

export const program = new Command('thumbs')
  .description('Scans a folder for videos and generates a thumbnail for each')
  .exitOverride(({ exitCode }) => {
    process.exit(exitCode ? ExitCode.UNABLE : ExitCode.SUCCESS)
  })

registerRunCommand(program)
registerStatusCommand(program)
registerRetryFailedCommand(program)
