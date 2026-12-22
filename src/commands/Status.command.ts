import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import { formatStatus } from '#src/commands/utils/formatStatus'
import { addDataOption } from '#src/commands/utils/options'
import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { readConfig } from '#src/commands/utils/readConfig'
import { runCommand } from '#src/commands/utils/runCommand'
import { openDatabase } from '#src/modules/database/openDatabase'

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
      await runCommand(showStatus(flags))
    },
  )
