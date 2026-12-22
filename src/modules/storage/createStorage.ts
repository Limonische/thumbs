import type { AppConfig } from '#src/common/App.config'
import LocalStorage from '#src/modules/storage/Local.storage'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorage.interface'

export const createStorage = async ({ storage }: AppConfig): Promise<ThumbnailStorageInterface> => {
  switch (storage.driver) {
    case 'local':
      return new LocalStorage(storage.outputDir)
    case 's3': {
      const { createS3Client, default: S3Storage } = await import('#src/modules/storage/S3.storage')

      return new S3Storage(createS3Client(storage), storage)
    }
  }
}
