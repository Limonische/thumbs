import type { Command } from 'commander'

import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatStatus } from '#src/commands/utils/formatStatus'
import { addDataOption } from '#src/commands/utils/options'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { readConfig } from '#src/commands/utils/readConfig'
import { openDatabase } from '#src/infrastructure/database/openDatabase'

const MAX_FAILURES = 20

const showStatus = (flags: ConfigFlags) => async () => {
  const { videos, connection } = await openDatabase(readConfig(flags), { mustExist: true })

  try {
    const status = formatStatus(await videos.countByStatus(), await videos.listFailures(MAX_FAILURES))

    process.stdout.write(`${status}\n`)

    return ExitCode.SUCCESS
  } finally {
    await connection.close()
  }
}

export const registerStatusCommand = (program: Command) =>
  addDataOption(program.command('status').description('show progress and recent failures')).action(
    async (flags: ConfigFlags) => {
      await executeCommand(showStatus(flags))
    },
  )
