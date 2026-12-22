import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { settlesWithin } from '#src/common/utils/settlesWithin'
import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'
import type { DirectoryEntry } from '#src/modules/file-system/types/DirectoryEntry.type'

export default class DeadlineFileSystem implements FileSystemInterface {
  constructor(
    private readonly fileSystem: FileSystemInterface,
    private readonly stuck: StuckOperationsTracker,
    private readonly deadlineMs: number,
  ) {}

  public async *listDirectory(path: string): AsyncGenerator<DirectoryEntry> {
    const entries = this.fileSystem.listDirectory(path)[Symbol.asyncIterator]()

    try {
      for (let entry = await this.guard(path, entries.next()); !entry.done;) {
        yield entry.value

        entry = await this.guard(path, entries.next())
      }
    } finally {
      // Not awaited, because closing a listing that is stuck never finishes.
      entries.return?.().catch(() => undefined)
    }
  }

  public async getFileInfo(path: string) {
    return await this.guard(path, this.fileSystem.getFileInfo(path))
  }

  private async guard<T>(path: string, operation: Promise<T>) {
    if (await settlesWithin(operation, this.deadlineMs)) return await operation

    this.stuck.track(operation)

    throw new Error(`${path} did not respond within ${this.deadlineMs / 1_000} seconds`)
  }
}
