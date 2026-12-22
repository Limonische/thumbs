import type { AppConfig } from '#src/common/config'
import LocalStorage from '#src/modules/storage/LocalStorage'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorageInterface'

export const createStorage = async ({ storage }: AppConfig): Promise<ThumbnailStorageInterface> => {
  switch (storage.driver) {
    case 'local':
      return new LocalStorage(storage.outputDir)
    case 's3': {
      const { createS3Client, default: S3Storage } = await import('#src/modules/storage/S3Storage')

      return new S3Storage(createS3Client(storage), storage)
    }
  }
}
