import type { Dirent } from 'node:fs'
import { opendir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { hasErrorCode } from '#src/common/utils/hasErrorCode'
import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'
import type { DirectoryEntry } from '#src/modules/file-system/types/DirectoryEntry.type'
import type { FileInfo } from '#src/modules/file-system/types/FileInfo.type'

export default class NodeFileSystem implements FileSystemInterface {
  public async *listDirectory(path: string): AsyncGenerator<DirectoryEntry> {
    for await (const entry of await opendir(path)) {
      yield { name: entry.name, path: join(path, entry.name), kind: this.getKind(entry) }
    }
  }

  public async getFileInfo(path: string): Promise<FileInfo | null> {
    try {
      const stats = await stat(path)

      return { path, size: stats.size, modifiedAt: Math.floor(stats.mtimeMs), isDirectory: stats.isDirectory() }
    } catch (error) {
      if (hasErrorCode(error, ['ENOENT', 'ENOTDIR'])) return null

      throw error
    }
  }

  private getKind(entry: Dirent) {
    if (entry.isFile()) return 'file'

    return entry.isDirectory() ? 'directory' : 'other'
  }
}
