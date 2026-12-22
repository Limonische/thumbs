import { join } from 'node:path/posix'

import type FileSystemInterface from '#src/infrastructure/filesystem/FileSystemInterface'
import SourceUnreadableException from '#src/infrastructure/filesystem/SourceUnreadableException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'

export default class SourceFolder {
  constructor(
    private readonly fileSystem: FileSystemInterface,
    private readonly path: string,
  ) {}

  public getPath(videoPath: string) {
    return join(this.path, videoPath)
  }

  public async getFileInfo(videoPath: string) {
    const info = await this.fileSystem.getFileInfo(this.getPath(videoPath)).catch(async (error: unknown) => {
      await this.assertAvailable()

      throw error
    })

    if (!info) await this.assertAvailable()

    return info
  }

  public async assertReadable() {
    try {
      await this.isEmpty()
    } catch (error) {
      throw new SourceUnreadableException(this.path, error)
    }
  }

  public async assertAvailable() {
    let isEmpty: boolean

    try {
      isEmpty = await this.isEmpty()
    } catch (error) {
      throw new UnavailableException(`The source folder ${this.path} cannot be read`, { cause: error })
    }

    if (isEmpty) throw new UnavailableException(`The source folder ${this.path} is empty`)
  }

  private async isEmpty() {
    const entries = this.fileSystem.listDirectory(this.path)[Symbol.asyncIterator]()
    const { done = false } = await entries.next()

    await entries.return?.()

    return done
  }
}
