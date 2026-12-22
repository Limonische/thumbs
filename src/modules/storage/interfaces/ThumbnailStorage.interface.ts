export default interface ThumbnailStorageInterface {
  store(key: string, filePath: string): Promise<void>
  exists(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}
