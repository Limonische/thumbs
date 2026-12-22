import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import { addDataOption } from '#src/commands/utils/options'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { readConfig } from '#src/commands/utils/readConfig'
import { runCommand } from '#src/commands/utils/runCommand'
import { formatCount } from '#src/common/utils/formatCount'
import { openDatabase } from '#src/modules/database/openDatabase'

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
      await runCommand(retryFailed(flags))
    },
  )
