import { sql } from 'drizzle-orm'

import { connectToDatabase } from '#src/infrastructure/database/connectToDatabase'

export const createTestDatabase = async (databaseUrl?: string) => {
  const connection = await connectToDatabase({ databaseUrl })

  await connection.migrate()

  return {
    ...connection,
    clear: async () => {
      await connection.database.execute(sql`truncate sources, videos, attempts restart identity`)
    },
  }
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>
