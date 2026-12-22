import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addDataOption, readConfig } from '#src/commands/utils/readConfig'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import { formatStatus } from '#src/commands/utils/formatStatus'
import { runCommand } from '#src/commands/utils/runCommand'
import { openCatalog } from '#src/modules/catalog/openCatalog'

const MAX_FAILURES = 20

const showStatus = (flags: ConfigFlags) => async () => {
  const { videos, connection } = await openCatalog(readConfig(flags), { mustExist: true })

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
