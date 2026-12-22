import type { VideoRecord } from '#src/modules/catalog/types/VideoRecord.type'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export const createJob = ({ id, path, size, modifiedAt }: VideoRecord): ThumbnailJob => ({
  videoId: id,
  path,
  size,
  modifiedAt,
})
