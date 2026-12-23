import type { VideoRecord } from '#src/infrastructure/database/schema'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'

export const createJob = ({ id, path, size, modifiedAt }: VideoRecord, widths = [320, 640]): ThumbnailJob => ({
  videoId: id,
  path,
  size,
  modifiedAt,
  widths,
})
