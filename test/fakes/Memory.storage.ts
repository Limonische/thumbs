import { readFile } from 'node:fs/promises'

import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'

export default class MemoryStorage implements ThumbnailStorageInterface {
  public readonly location = 'memory'
  public readonly files = new Map<string, Buffer>()

  private readonly pendingErrors: Error[] = []

  public failNext(...errors: Error[]) {
    this.pendingErrors.push(...errors)
  }

  public async store(key: string, filePath: string) {
    this.throwPendingError()
    this.files.set(key, await readFile(filePath))
  }

  public async exists(key: string) {
    this.throwPendingError()

    return await Promise.resolve(this.files.has(key))
  }

  public async delete(key: string) {
    this.throwPendingError()
    this.files.delete(key)
    await Promise.resolve()
  }

  private throwPendingError() {
    const error = this.pendingErrors.shift()

    if (error) throw error
  }
}
