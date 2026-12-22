import { join } from 'node:path'

import type { AppConfig } from '#src/common/config/App.config'
import AttemptRepository from '#src/modules/catalog/Attempt.repository'
import SourceRepository from '#src/modules/catalog/Source.repository'
import VideoRepository from '#src/modules/catalog/Video.repository'
import type { DatabaseConnection } from '#src/modules/database/createDatabase'
import { createDatabase } from '#src/modules/database/createDatabase'
import DatabaseLock from '#src/modules/database/Database.lock'

const openEmbeddedDatabase = async (dataDir: string): Promise<DatabaseConnection> => {
  const lock = await DatabaseLock.acquire(dataDir)

  try {
    const connection = await createDatabase({ dataDir: join(dataDir, 'database') })

    await connection.migrate()

    return {
      ...connection,
      close: async () => {
        await connection.close()
        await lock.release()
      },
    }
  } catch (error) {
    await lock.release()

    throw error
  }
}

export const openCatalog = async ({ databaseUrl, dataDir }: AppConfig) => {
  const connection = databaseUrl ? await createDatabase({ databaseUrl }) : await openEmbeddedDatabase(dataDir)

  return {
    connection,
    videos: new VideoRepository(connection.database),
    attempts: new AttemptRepository(connection.database),
    sources: new SourceRepository(connection.database),
  }
}

export type Catalog = Awaited<ReturnType<typeof openCatalog>>
