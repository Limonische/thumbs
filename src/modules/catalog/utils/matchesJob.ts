import { and, eq } from 'drizzle-orm'

import { videos } from '#src/modules/catalog/Catalog.schema'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export const matchesJob = ({ videoId, size, modifiedAt }: ThumbnailJob) =>
  and(eq(videos.id, videoId), eq(videos.size, size), eq(videos.modifiedAt, modifiedAt))
