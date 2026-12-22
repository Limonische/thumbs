import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import SourceUnreadableException from '#src/modules/file-system/exceptions/SourceUnreadable.exception'
import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'

export default class SourceFolder {
  constructor(
    private readonly fileSystem: FileSystemInterface,
    private readonly path: string,
  ) {}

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
    for await (const { path } of this.fileSystem.listDirectory(this.path)) return !path

    return true
  }
}
