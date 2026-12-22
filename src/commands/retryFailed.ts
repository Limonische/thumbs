import type { Command } from 'commander'

import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatCount } from '#src/commands/utils/formatCount'
import { addDataOption } from '#src/commands/utils/options'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { readConfig } from '#src/commands/utils/readConfig'
import { openDatabase } from '#src/infrastructure/database/openDatabase'

const retryFailed = (flags: ConfigFlags) => async () => {
  const { videos, connection } = await openDatabase(readConfig(flags), { mustExist: true })

  try {
    const count = await videos.retryFailed()

    process.stdout.write(`${formatCount(count, 'video')} will be tried again on the next scan\n`)

    return ExitCode.SUCCESS
  } finally {
    await connection.close()
  }
}

export const registerRetryFailedCommand = (program: Command) =>
  addDataOption(program.command('retry-failed').description('try failed videos again on the next scan')).action(
    async (flags: ConfigFlags) => {
      await executeCommand(retryFailed(flags))
    },
  )
