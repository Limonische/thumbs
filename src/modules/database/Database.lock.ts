import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { hasErrorCode } from '#src/common/utils/hasErrorCode'
import DatabaseLockedException from '#src/modules/database/exceptions/DatabaseLocked.exception'

export default class DatabaseLock {
  private constructor(private readonly path: string) {}

  public static async acquire(dataDir: string): Promise<DatabaseLock> {
    const path = join(dataDir, 'lock')

    await mkdir(dataDir, { recursive: true })

    try {
      await writeFile(path, String(process.pid), { flag: 'wx' })

      return new DatabaseLock(path)
    } catch (error) {
      if (!hasErrorCode(error, ['EEXIST'])) throw error
    }

    const ownerId = Number(await readFile(path, 'utf8'))

    if (this.isRunning(ownerId)) throw new DatabaseLockedException(dataDir, ownerId)

    await rm(path, { force: true })

    return await this.acquire(dataDir)
  }

  public async release() {
    await rm(this.path, { force: true })
  }

  private static isRunning(processId: number) {
    if (!processId || processId === process.pid) return false

    try {
      return process.kill(processId, 0)
    } catch (error) {
      return hasErrorCode(error, ['EPERM'])
    }
  }
}
