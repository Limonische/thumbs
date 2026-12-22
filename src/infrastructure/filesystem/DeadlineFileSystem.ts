import type FileSystemInterface from '#src/infrastructure/filesystem/FileSystemInterface'
import type { DirectoryEntry } from '#src/infrastructure/filesystem/FileSystemInterface'
import type StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'

export default class DeadlineFileSystem implements FileSystemInterface {
  constructor(
    private readonly fileSystem: FileSystemInterface,
    private readonly stuck: StuckOperationsTracker,
    private readonly deadlineMs: number,
  ) {}

  public async *listDirectory(path: string): AsyncGenerator<DirectoryEntry> {
    const entries = this.fileSystem.listDirectory(path)[Symbol.asyncIterator]()

    const readNext = () => this.stuck.runWithin(this.deadlineMs, path, () => entries.next())

    try {
      for (let entry = await readNext(); !entry.done; entry = await readNext()) yield entry.value
    } finally {
      // Not awaited, because closing a listing that is stuck never finishes.
      entries.return?.().catch(() => undefined)
    }
  }

  public async getFileInfo(path: string) {
    return await this.stuck.runWithin(this.deadlineMs, path, () => this.fileSystem.getFileInfo(path))
  }
}
