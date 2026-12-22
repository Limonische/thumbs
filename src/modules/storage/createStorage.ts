import type { AppConfig } from '#src/common/config/App.config'
import { FILE_SYSTEM_DEADLINE_MS } from '#src/common/constants/Durations.constant'
import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import DeadlineStorage from '#src/modules/storage/Deadline.storage'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'
import LocalStorage from '#src/modules/storage/Local.storage'

export const createStorage = async (
  { storage }: AppConfig,
  stuck: StuckOperationsTracker,
): Promise<ThumbnailStorageInterface> => {
  if (storage.driver === 'local') {
    return new DeadlineStorage(new LocalStorage(storage.outputDir), stuck, FILE_SYSTEM_DEADLINE_MS)
  }

  const [{ createS3Client }, { default: S3Storage }] = await Promise.all([
    import('#src/modules/storage/createS3Client'),
    import('#src/modules/storage/S3.storage'),
  ])

  return new S3Storage(createS3Client(storage), storage)
}
