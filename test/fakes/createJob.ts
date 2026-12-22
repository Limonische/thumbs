import type { VideoRecord } from '#src/modules/database/Database.schema'
import type { ThumbnailJob } from '#src/modules/queue/JobProducer.interface'

export const createJob = ({ id, path, size, modifiedAt }: VideoRecord): ThumbnailJob => ({
  videoId: id,
  path,
  size,
  modifiedAt,
})
