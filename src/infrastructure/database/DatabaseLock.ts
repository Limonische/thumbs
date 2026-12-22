import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { z } from 'zod'

import DatabaseLockedException from '#src/infrastructure/database/DatabaseLockedException'
import { hasErrorCode } from '#src/shared/utils/errors'

export const lockOwnerSchema = z.object({
  token: z.string(),
  host: z.string(),
  processId: z.number().int(),
  startedAt: z.string(),
})

export type LockOwner = z.output<typeof lockOwnerSchema>

const OWNER_FILE = 'owner.json'
const MAX_TRIES = 10

export default class DatabaseLock {
  private constructor(
    private readonly path: string,
    private readonly owner: LockOwner,
  ) {}

  public static async acquire(dataDir: string): Promise<DatabaseLock> {
    const lock = new DatabaseLock(join(dataDir, 'lock'), {
      token: randomUUID(),
      host: hostname(),
      processId: process.pid,
      startedAt: new Date().toISOString(),
    })

    await mkdir(dataDir, { recursive: true })

    for (let count = 0; count < MAX_TRIES; count++) {
      if (await lock.createFolder(lock.path)) return lock

      await lock.removeStaleLock()
    }

    throw new DatabaseLockedException(lock.path)
  }

  public async release() {
    await this.removeFolder(this.path)
  }

  private async removeStaleLock() {
    const owner = await this.readOwner()

    if (!owner) return

    const claimPath = `${this.path}-${owner.token}`

    if (this.isRunning(owner) || !(await this.createFolder(claimPath))) {
      throw new DatabaseLockedException(this.path, owner)
    }

    try {
      if ((await this.readOwner())?.token === owner.token) await this.removeFolder(this.path)
    } finally {
      await this.removeFolder(claimPath)
    }
  }

  private async readOwner() {
    try {
      return lockOwnerSchema.parse(JSON.parse(await readFile(join(this.path, OWNER_FILE), 'utf8')))
    } catch (error) {
      if (hasErrorCode(error, ['ENOENT'])) return null

      throw new DatabaseLockedException(this.path)
    }
  }

  private isRunning({ host, processId }: LockOwner) {
    if (host !== this.owner.host) return true

    if (processId === this.owner.processId) return false

    try {
      return process.kill(processId, 0)
    } catch (error) {
      return hasErrorCode(error, ['EPERM'])
    }
  }

  // Renaming a folder onto one with content fails on every file system, so only one process can succeed.
  private async createFolder(path: string) {
    const temporaryPath = this.createTemporaryPath()

    await mkdir(temporaryPath)
    await writeFile(join(temporaryPath, OWNER_FILE), JSON.stringify(this.owner))

    try {
      await rename(temporaryPath, path)

      return true
    } catch (error) {
      await rm(temporaryPath, { recursive: true })

      if (hasErrorCode(error, ['ENOTEMPTY', 'EEXIST'])) return false

      throw error
    }
  }

  // Deleting the folder in place could also delete the lock of a process that takes it at the same moment.
  private async removeFolder(path: string) {
    const temporaryPath = this.createTemporaryPath()

    await rename(path, temporaryPath)
    await rm(temporaryPath, { recursive: true })
  }

  private createTemporaryPath() {
    return `${this.path}-${randomUUID()}`
  }
}
