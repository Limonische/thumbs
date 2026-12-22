export type DirectoryEntry = {
  name: string
  path: string
  kind: 'file' | 'directory' | 'other'
}
