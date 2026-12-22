import { fileURLToPath } from 'node:url'

import type { ExtractTablesWithRelations } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'

import { CLOSE_DEADLINE_MS } from '#src/common/constants/Durations.constant'
import { settlesWithin } from '#src/common/utils/settlesWithin'
import * as schema from '#src/modules/database/Database.schema'
import { withDatabaseErrors } from '#src/modules/database/utils/toDatabaseError'

export type Database = PgDatabase<PgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>

export type DatabaseConnection = {
  database: Database
  migrate: () => Promise<void>
  ping: () => Promise<void>
  close: () => Promise<void>
}

export type DatabaseOptions = {
  databaseUrl?: string
  dataDir?: string
  queryTimeoutMs?: number
}

const CONNECTION_TIMEOUT_MS = 5_000
const QUERY_TIMEOUT_MS = 60_000

const migrationsFolder = fileURLToPath(new URL('./migrations', import.meta.url))

const createPostgresDatabase = async (databaseUrl: string, queryTimeoutMs: number): Promise<DatabaseConnection> => {
  const [{ drizzle }, { migrate }, { Pool }] = await Promise.all([
    import('drizzle-orm/node-postgres'),
    import('drizzle-orm/node-postgres/migrator'),
    import('pg'),
  ])

  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    query_timeout: queryTimeoutMs,
    keepAlive: true,
  })

  // Without these listeners, losing a connection crashes the process. The next query reports the problem.
  pool.on('error', () => undefined)
  pool.on('connect', client => client.on('error', () => undefined))

  const database = drizzle({ client: pool, schema })

  return {
    database,
    migrate: () => withDatabaseErrors(() => migrate(database, { migrationsFolder })),
    ping: async () => {
      await withDatabaseErrors(() => database.execute(sql`select 1`))
    },
    close: async () => {
      await settlesWithin(pool.end(), CLOSE_DEADLINE_MS)
    },
  }
}

const createEmbeddedDatabase = async (dataDir?: string): Promise<DatabaseConnection> => {
  const [{ drizzle }, { migrate }, { PGlite }] = await Promise.all([
    import('drizzle-orm/pglite'),
    import('drizzle-orm/pglite/migrator'),
    import('@electric-sql/pglite'),
  ])

  const client = await PGlite.create(dataDir)
  const database = drizzle({ client, schema })

  return {
    database,
    migrate: () => migrate(database, { migrationsFolder }),
    ping: async () => {
      await database.execute(sql`select 1`)
    },
    close: () => client.close(),
  }
}

export const createDatabase = ({ databaseUrl, dataDir, queryTimeoutMs = QUERY_TIMEOUT_MS }: DatabaseOptions) =>
  databaseUrl ? createPostgresDatabase(databaseUrl, queryTimeoutMs) : createEmbeddedDatabase(dataDir)
