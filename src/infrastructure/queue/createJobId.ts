import { createHash } from 'node:crypto'

import type { ThumbnailJob } from '#src/infrastructure/queue/JobProducerInterface'

export const createJobId = ({ path, size, modifiedAt }: ThumbnailJob) => {
  const hash = createHash('sha256')
    .update(JSON.stringify([path, size, modifiedAt]))
    .digest('hex')

  return `thumb-${hash}`
}
