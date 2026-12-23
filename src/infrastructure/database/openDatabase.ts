import { access } from 'node:fs/promises'
import { join } from 'node:path'

import type { AppConfig } from '#src/config'
import AttemptRepository from '#src/infrastructure/database/AttemptRepository'
import type { DatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import DatabaseLock from '#src/infrastructure/database/DatabaseLock'
import SourceRepository from '#src/infrastructure/database/SourceRepository'
import VideoRepository from '#src/infrastructure/database/VideoRepository'
import ConfigurationException from '#src/shared/exceptions/ConfigurationException'

const assertDatabaseExists = async (dataDir: string) => {
  try {
    await access(join(dataDir, 'database'))
  } catch {
    throw new ConfigurationException(`There is no database in ${dataDir}. Run "thumbs run" first, or set DATA_DIR`)
  }
}

const acquireLock = async (dataDir: string) => {
  try {
    return await DatabaseLock.acquire(dataDir)
  } catch (error) {
    if (error instanceof ConfigurationException) throw error

    throw new ConfigurationException(`Cannot use ${dataDir}. Set DATA_DIR to another folder`, { cause: error })
  }
}

const openEmbeddedDatabase = async (dataDir: string): Promise<DatabaseConnection> => {
  const lock = await acquireLock(dataDir)

  try {
    const connection = await createDatabaseConnection({ dataDir: join(dataDir, 'database') })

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

  const connection = databaseUrl ? await createDatabaseConnection({ databaseUrl }) : await openEmbeddedDatabase(dataDir)

  return {
    connection,
    videos: new VideoRepository(connection.database),
    attempts: new AttemptRepository(connection.database),
    sources: new SourceRepository(connection.database),
  }
}

export type OpenDatabase = Awaited<ReturnType<typeof openDatabase>>
