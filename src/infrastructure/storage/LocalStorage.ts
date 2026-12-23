import { randomUUID } from 'node:crypto'
import { access, constants, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import { hasErrorCode } from '#src/shared/utils/errors'

const OUTAGE_CODES = ['ENOSPC', 'EDQUOT', 'EIO', 'EROFS', 'ESTALE', 'ENOTCONN']

export default class LocalStorage implements ThumbnailStorageInterface {
  constructor(public readonly location: string) {}

  public async store(key: string, filePath: string) {
    const targetPath = join(this.location, key)
    const temporaryPath = join(dirname(targetPath), `.thumbs-${randomUUID()}.tmp`)

    await this.detectOutage(async () => {
      try {
        await mkdir(dirname(targetPath), { recursive: true })
        await copyFile(filePath, temporaryPath)
        await rename(temporaryPath, targetPath)
      } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => undefined)

        throw error
      }
    })
  }

  public async exists(key: string) {
    return this.detectOutage(async () => {
      try {
        await access(join(this.location, key))

        return true
      } catch (error) {
        if (hasErrorCode(error, ['ENOENT', 'ENOTDIR'])) return false

        throw error
      }
    })
  }

  public async delete(key: string) {
    await this.detectOutage(() => rm(join(this.location, key), { force: true }))
  }

  private async detectOutage<T>(operation: () => Promise<T>) {
    try {
      return await operation()
    } catch (error) {
      if (hasErrorCode(error, OUTAGE_CODES) || !(await this.isUsable())) {
        throw new UnavailableException(`Cannot write to the output folder ${this.location}`, { cause: error })
      }

      throw error
    }
  }

  private async isUsable() {
    try {
      await mkdir(this.location, { recursive: true })
      await access(this.location, constants.W_OK)

      return true
    } catch {
      return false
    }
  }
}
