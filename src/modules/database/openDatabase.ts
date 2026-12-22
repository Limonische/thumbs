import { access } from 'node:fs/promises'
import { join } from 'node:path'

import type { AppConfig } from '#src/common/App.config'
import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import AttemptRepository from '#src/modules/database/Attempt.repository'
import type { DatabaseConnection } from '#src/modules/database/connectToDatabase'
import { connectToDatabase } from '#src/modules/database/connectToDatabase'
import DatabaseLock from '#src/modules/database/Database.lock'
import SourceRepository from '#src/modules/database/Source.repository'
import VideoRepository from '#src/modules/database/Video.repository'

const assertDatabaseExists = async (dataDir: string) => {
  try {
    await access(join(dataDir, 'database'))
  } catch {
    throw new ConfigurationException(`There is no database in ${dataDir}. Run "thumbs run" first, or set DATA_DIR`)
  }
}

const openEmbeddedDatabase = async (dataDir: string): Promise<DatabaseConnection> => {
  const lock = await DatabaseLock.acquire(dataDir)

  try {
    const connection = await connectToDatabase({ dataDir: join(dataDir, 'database') })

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

export const openDatabase = async ({ databaseUrl, dataDir }: AppConfig, { mustExist = false } = {}) => {
  if (mustExist && !databaseUrl) await assertDatabaseExists(dataDir)

  const connection = databaseUrl ? await connectToDatabase({ databaseUrl }) : await openEmbeddedDatabase(dataDir)

  return {
    connection,
    videos: new VideoRepository(connection.database),
    attempts: new AttemptRepository(connection.database),
    sources: new SourceRepository(connection.database),
  }
}

export type OpenDatabase = Awaited<ReturnType<typeof openDatabase>>
