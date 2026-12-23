import { createHash } from 'node:crypto'

import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'

export const createJobId = ({ path, size, modifiedAt, widths }: ThumbnailJob) => {
  const hash = createHash('sha256')
    .update(JSON.stringify([path, size, modifiedAt, widths]))
    .digest('hex')

  return `thumb-${hash}`
}
