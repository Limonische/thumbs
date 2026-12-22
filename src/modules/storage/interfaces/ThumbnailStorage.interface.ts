export default interface ThumbnailStorageInterface {
  readonly location: string
  store(key: string, filePath: string): Promise<void>
  exists(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}
