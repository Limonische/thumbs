import type { AppConfig } from '#src/config'
import LocalStorage from '#src/infrastructure/storage/LocalStorage'
import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'

export const createStorage = async ({ storage }: AppConfig): Promise<ThumbnailStorageInterface> => {
  switch (storage.driver) {
    case 'local':
      return new LocalStorage(storage.outputDir)
    case 's3': {
      const { createS3Client, default: S3Storage } = await import('#src/infrastructure/storage/S3Storage')

      return new S3Storage(createS3Client(storage), storage)
    }
  }
}
