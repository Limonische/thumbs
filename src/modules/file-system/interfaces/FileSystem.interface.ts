import type { DirectoryEntry } from '#src/modules/file-system/types/DirectoryEntry.type'
import type { FileInfo } from '#src/modules/file-system/types/FileInfo.type'

export default interface FileSystemInterface {
  listDirectory(path: string): AsyncIterable<DirectoryEntry>
  getFileInfo(path: string): Promise<FileInfo | null>
}
