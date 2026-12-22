import type { Command } from 'commander'

import { createConfigFromFlags } from '#src/commands/utils/createConfigFromFlags'
import { executeCommand } from '#src/commands/utils/executeCommand'
import ExitCode from '#src/commands/utils/ExitCode'
import { requireDatabaseUrl } from '#src/config'
import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'

const migrate = async () => {
  const connection = await createDatabaseConnection({ databaseUrl: requireDatabaseUrl(createConfigFromFlags({})) })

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
