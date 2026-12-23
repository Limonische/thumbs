import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/createConfigFromFlags'
import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatCount } from '#src/commands/utils/formatCount'
import { addDataOption } from '#src/commands/utils/options'
import { openDatabase } from '#src/infrastructure/database/openDatabase'

const retryFailed = (flags: ConfigFlags) => async () => {
  const { videos, connection } = await openDatabase(createConfigFromFlags(flags), { mustExist: true })

  try {
    const count = await videos.retryFailed()

    process.stdout.write(`${formatCount(count, 'video')} will be tried again on the next scan\n`)

    return ExitCode.SUCCESS
  } finally {
    await connection.close()
  }
}

export const registerRetryFailedCommand = (program: Command) => {
  const command = program.command('retry-failed').description('try failed videos again on the next scan')

  addDataOption(command)

  command.action(async (flags: ConfigFlags) => {
    await executeCommand(retryFailed(flags))
  })
}
