import { sql } from 'drizzle-orm'

import { createDatabase } from '#src/modules/database/createDatabase'

export const createTestDatabase = async (databaseUrl?: string) => {
  const connection = await createDatabase({ databaseUrl })

  await connection.migrate()

  return {
    ...connection,
    clear: async () => {
      await connection.database.execute(sql`truncate sources, videos, attempts restart identity`)
    },
  }
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>
