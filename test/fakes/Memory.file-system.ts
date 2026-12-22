import { basename, dirname } from 'node:path/posix'

import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'
import type { DirectoryEntry } from '#src/modules/file-system/types/DirectoryEntry.type'
import type { FileInfo } from '#src/modules/file-system/types/FileInfo.type'

export default class MemoryFileSystem implements FileSystemInterface {
  public readonly listedPaths: string[] = []

  private readonly files = new Map<string, FileInfo>()
  private readonly symlinks = new Set<string>()
  private readonly errors = new Map<string, Error>()
  private readonly frozenPaths = new Set<string>()
  private isDisconnected = false

  public addFile(path: string, info: Partial<FileInfo> = {}) {
    this.files.set(path, { path, size: 100, modifiedAt: 1_000, isDirectory: false, ...info })
  }

  public removeFile(path: string) {
    this.files.delete(path)
  }

  public addSymlink(path: string) {
    this.symlinks.add(path)
  }

  public failOn(path: string, error: Error) {
    this.errors.set(path, error)
  }

  public freeze(path: string) {
    this.frozenPaths.add(path)
  }

  public disconnect() {
    this.isDisconnected = true
  }

  public reconnect() {
    this.isDisconnected = false
  }

  public async *listDirectory(path: string): AsyncGenerator<DirectoryEntry> {
    this.listedPaths.push(path)

    await this.respond(path)
    this.throwIfFailing(path)

    if (this.isDisconnected) return

    yield* this.getEntries(path)
  }

  public async getFileInfo(path: string) {
    await this.respond(path)
    this.throwIfFailing(path)

    if (this.isDisconnected) return null

    return this.files.get(path) ?? null
  }

  private async respond(path: string) {
    await (this.frozenPaths.has(path) ? new Promise(() => undefined) : Promise.resolve())
  }

  private getEntries(folder: string) {
    const entries = new Map<string, DirectoryEntry>()

    for (const path of this.files.keys()) {
      const child = this.getChild(folder, path)

      if (child) entries.set(child, { name: basename(child), path: child, kind: child === path ? 'file' : 'directory' })
    }

    for (const path of this.symlinks) {
      if (dirname(path) === folder) entries.set(path, { name: basename(path), path, kind: 'other' })
    }

    return entries.values()
  }

  private getChild(folder: string, path: string) {
    if (!path.startsWith(`${folder}/`)) return null

    const [name = ''] = path.slice(folder.length + 1).split('/')

    return `${folder}/${name}`
  }

  private throwIfFailing(path: string) {
    const error = this.errors.get(path)

    if (error) throw error
  }
}
