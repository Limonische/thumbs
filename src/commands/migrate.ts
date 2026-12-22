import type { Command } from 'commander'

import ExitCode from '#src/commands/ExitCode'
import { executeCommand } from '#src/commands/utils/executeCommand'
import { readConfig } from '#src/commands/utils/readConfig'
import { requireDatabaseUrl } from '#src/common/config'
import { connectToDatabase } from '#src/modules/database/connectToDatabase'

const migrate = async () => {
  const connection = await connectToDatabase({ databaseUrl: requireDatabaseUrl(readConfig({})) })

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
      await executeCommand(migrate)
    })
