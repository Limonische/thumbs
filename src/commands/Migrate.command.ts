import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode.enum.constant'
import { readConfig } from '#src/commands/utils/readConfig'
import { runCommand } from '#src/commands/utils/runCommand'
import { requireDatabaseUrl } from '#src/common/App.config'
import { createDatabase } from '#src/modules/database/createDatabase'

const migrate = async () => {
  const connection = await createDatabase({ databaseUrl: requireDatabaseUrl(readConfig({})) })

  try {
    await connection.migrate()
    process.stdout.write('The database is up to date\n')

    return ExitCode.SUCCESS
  } finally {
    await connection.close()
  }
}

export const registerMigrateCommand = (program: Command) =>
  program
    .command('migrate')
    .description('create or update the tables in Postgres (DATABASE_URL)')
    .action(async () => {
      await runCommand(migrate)
    })
