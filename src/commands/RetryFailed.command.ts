import type { Command } from 'commander'

import type { ConfigFlags } from '#src/commands/utils/readConfig'
import { addDataOption, readConfig } from '#src/commands/utils/readConfig'
import ExitCode from '#src/common/constants/ExitCode.enum.constant'
import { formatCount } from '#src/common/utils/formatCount'
import { runCommand } from '#src/commands/utils/runCommand'
import { openCatalog } from '#src/modules/catalog/openCatalog'

const retryFailed = (flags: ConfigFlags) => async () => {
  const { videos, connection } = await openCatalog(readConfig(flags), { mustExist: true })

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
