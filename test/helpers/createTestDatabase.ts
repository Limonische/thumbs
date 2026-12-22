import { sql } from 'drizzle-orm'

import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'

export const createTestDatabase = async (databaseUrl?: string) => {
  const connection = await createDatabaseConnection({ databaseUrl })

  await connection.migrate()

  return {
    ...connection,
    clear: async () => {
      await connection.database.execute(sql`truncate sources, videos, attempts restart identity`)
    },
  }
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>
