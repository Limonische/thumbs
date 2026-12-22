import type { AppConfig } from '#src/common/App.config'
import type StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'
import { FILE_SYSTEM_DEADLINE_MS } from '#src/modules/resilience/StuckOperations.tracker'
import DeadlineStorage from '#src/modules/storage/Deadline.storage'
import LocalStorage from '#src/modules/storage/Local.storage'
import type ThumbnailStorageInterface from '#src/modules/storage/ThumbnailStorage.interface'

export const createStorage = async (
  { storage }: AppConfig,
  stuck: StuckOperationsTracker,
): Promise<ThumbnailStorageInterface> => {
  if (storage.driver === 'local') {
    return new DeadlineStorage(new LocalStorage(storage.outputDir), stuck, FILE_SYSTEM_DEADLINE_MS)
  }

  const { createS3Client, default: S3Storage } = await import('#src/modules/storage/S3.storage')

  return new S3Storage(createS3Client(storage), storage)
}
