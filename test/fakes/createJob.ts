import type { VideoRecord } from '#src/modules/database/schema'
import type { ThumbnailJob } from '#src/modules/queue/JobProducerInterface'

export const createJob = ({ id, path, size, modifiedAt }: VideoRecord): ThumbnailJob => ({
  videoId: id,
  path,
  size,
  modifiedAt,
})
