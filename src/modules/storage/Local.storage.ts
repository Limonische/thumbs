import { randomUUID } from 'node:crypto'
import { access, constants, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { hasErrorCode } from '#src/common/utils/hasErrorCode'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'

const OUTAGE_CODES = ['ENOSPC', 'EDQUOT', 'EIO', 'EROFS', 'ESTALE', 'ENOTCONN']

export default class LocalStorage implements ThumbnailStorageInterface {
  constructor(private readonly outputDir: string) {}

  public get location() {
    return this.outputDir
  }

  public async store(key: string, filePath: string) {
    const targetPath = this.getPath(key)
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
    return await this.detectOutage(async () => {
      try {
        await access(this.getPath(key))

        return true
      } catch (error) {
        if (hasErrorCode(error, ['ENOENT', 'ENOTDIR'])) return false

        throw error
      }
    })
  }

  public async delete(key: string) {
    await this.detectOutage(() => rm(this.getPath(key), { force: true }))
  }

  private getPath(key: string) {
    return join(this.outputDir, key)
  }

  private async detectOutage<T>(operation: () => Promise<T>) {
    try {
      return await operation()
    } catch (error) {
      if (hasErrorCode(error, OUTAGE_CODES) || !(await this.isUsable())) {
        throw new UnavailableException(`Cannot write to the output folder ${this.outputDir}`, { cause: error })
      }

      throw error
    }
  }

  private async isUsable() {
    try {
      await mkdir(this.outputDir, { recursive: true })
      await access(this.outputDir, constants.W_OK)

      return true
    } catch {
      return false
    }
  }
}
