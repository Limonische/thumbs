import type { AppConfig } from '#src/common/config/App.config'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'
import LocalStorage from '#src/modules/storage/Local.storage'

export const createStorage = async ({ storage }: AppConfig): Promise<ThumbnailStorageInterface> => {
  if (storage.driver === 'local') return new LocalStorage(storage.outputDir)

  const [{ createS3Client }, { default: S3Storage }] = await Promise.all([
    import('#src/modules/storage/createS3Client'),
    import('#src/modules/storage/S3.storage'),
  ])

  return new S3Storage(createS3Client(storage), storage)
}
