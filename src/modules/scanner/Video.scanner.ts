import { extname, relative } from 'node:path/posix'

import type FileSystemInterface from '#src/modules/file-system/interfaces/FileSystem.interface'
import type { DirectoryEntry } from '#src/modules/file-system/types/DirectoryEntry.type'
import type { FileInfo } from '#src/modules/file-system/types/FileInfo.type'
import SourceUnreadableException from '#src/modules/file-system/exceptions/SourceUnreadable.exception'
import type { ScannedVideo } from '#src/modules/scanner/types/ScannedVideo.type'

const MACOS_COMPANION_PREFIX = '._'
const REPLACEMENT_CHARACTER = '\uFFFD'
const PARALLEL_READS = 16

export type VideoScannerOptions = {
  extensions: string[]
  excludedPaths: string[]
  settleMs: number
}

export type UnreadableHandler = (path: string, error: unknown) => void

export type WalkOptions = {
  onUnreadable: UnreadableHandler
  signal: AbortSignal
}

export default class VideoScanner {
  private readonly extensions: Set<string>
  private readonly excludedPaths: Set<string>

  constructor(
    private readonly fileSystem: FileSystemInterface,
    private readonly options: VideoScannerOptions,
  ) {
    this.extensions = new Set(options.extensions.map(extension => `.${extension.toLowerCase()}`))
    this.excludedPaths = new Set(options.excludedPaths)
  }

  public async *walk(sourceDir: string, options: WalkOptions): AsyncGenerator<ScannedVideo> {
    const readings: Promise<ScannedVideo | null>[] = []

    for await (const path of this.listVideos(sourceDir, options)) {
      readings.push(this.readVideo(path, sourceDir, options))

      if (readings.length < PARALLEL_READS) continue

      const video = await readings.shift()

      if (video) yield video
    }

    for (const reading of readings) {
      const video = await reading

      options.signal.throwIfAborted()

      if (video) yield video
    }
  }

  private async *listVideos(sourceDir: string, { onUnreadable, signal }: WalkOptions) {
    const folders = [sourceDir]

    for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
      signal.throwIfAborted()

      const subfolders: string[] = []

      try {
        for await (const entry of this.fileSystem.listDirectory(folder)) {
          signal.throwIfAborted()

          if (this.isFolderToWalk(entry)) subfolders.push(entry.path)

          if (this.isVideo(entry)) yield entry.path
        }
      } catch (error) {
        signal.throwIfAborted()

        if (folder === sourceDir) throw new SourceUnreadableException(sourceDir, error)

        onUnreadable(relative(sourceDir, folder), error)
      }

      folders.push(...subfolders.reverse())
    }
  }

  private isFolderToWalk({ kind, path }: DirectoryEntry) {
    return kind === 'directory' && !this.excludedPaths.has(path)
  }

  private isVideo({ kind, name }: DirectoryEntry) {
    return (
      kind === 'file' && !name.startsWith(MACOS_COMPANION_PREFIX) && this.extensions.has(extname(name).toLowerCase())
    )
  }

  private async readVideo(path: string, sourceDir: string, { onUnreadable }: WalkOptions) {
    try {
      const info = await this.fileSystem.getFileInfo(path)

      if (!info && path.includes(REPLACEMENT_CHARACTER)) throw new Error('The file name is not valid UTF-8')

      return info && this.createVideo(info, sourceDir)
    } catch (error) {
      onUnreadable(relative(sourceDir, path), error)

      return null
    }
  }

  private createVideo({ path, size, modifiedAt }: FileInfo, sourceDir: string): ScannedVideo {
    return {
      path: relative(sourceDir, path),
      size,
      modifiedAt,
      isSettling: this.isSettling(modifiedAt),
    }
  }

  private isSettling(modifiedAt: number) {
    const age = Date.now() - modifiedAt

    return age >= 0 && age < this.options.settleMs
  }
}
