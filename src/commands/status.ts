import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/createConfigFromFlags'
import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { formatStatus } from '#src/commands/utils/formatStatus'
import { addDataOption } from '#src/commands/utils/options'
import { openDatabase } from '#src/infrastructure/database/openDatabase'

const MAX_FAILURES = 20

const showStatus = async (flags: ConfigFlags) => {
  const { videos, connection } = await openDatabase(createConfigFromFlags(flags), { mustExist: true })

  try {
    const status = formatStatus(await videos.countByStatus(), await videos.listFailures(MAX_FAILURES))

    process.stdout.write(`${status}\n`)

    return ExitCode.SUCCESS
  } finally {
    await connection.close()
  }
}

export const registerStatusCommand = (program: Command) => {
  const command = program.command('status').description('show progress and recent failures')

  addDataOption(command)

  command.action(async (flags: ConfigFlags) => {
    await executeCommand(() => showStatus(flags))
  })
}
