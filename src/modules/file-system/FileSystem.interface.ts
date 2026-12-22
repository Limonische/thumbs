export type DirectoryEntry = {
  name: string
  path: string
  kind: 'file' | 'directory' | 'other'
}

export type FileInfo = {
  path: string
  size: number
  modifiedAt: number
  isDirectory: boolean
}

export default interface FileSystemInterface {
  listDirectory(path: string): AsyncIterable<DirectoryEntry>
  getFileInfo(path: string): Promise<FileInfo | null>
}
