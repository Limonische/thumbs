import type { VideoRecord } from '#src/infrastructure/database/schema'
import type { ThumbnailJob } from '#src/infrastructure/queue/JobProducerInterface'

export const createJob = ({ id, path, size, modifiedAt }: VideoRecord): ThumbnailJob => ({
  videoId: id,
  path,
  size,
  modifiedAt,
})
