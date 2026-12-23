import { describe, expect, it } from 'vitest'

import { createJobId } from '#src/infrastructure/queue/createJobId'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'

const job: ThumbnailJob = { videoId: 1, path: 'trips/a.mp4', size: 1, modifiedAt: 1, widths: [320, 640] }

describe('createJobId', () => {
  it('is a prefixed hash, which BullMQ accepts as a custom ID', () => {
    expect(createJobId(job)).toMatch(/^thumb-[0-9a-f]{64}$/)
  })

  it('is the same for the same version of a video', () => {
    expect(createJobId({ ...job, videoId: 99 })).toBe(createJobId(job))
  })

  it('changes with the size, modified time, path and widths', () => {
    expect(createJobId({ ...job, size: 2 })).not.toBe(createJobId(job))
    expect(createJobId({ ...job, modifiedAt: 2 })).not.toBe(createJobId(job))
    expect(createJobId({ ...job, path: 'trips/b.mp4' })).not.toBe(createJobId(job))
    expect(createJobId({ ...job, widths: [320] })).not.toBe(createJobId(job))
  })

  it('does not confuse a path ending in a digit with a longer size', () => {
    expect(createJobId({ ...job, path: 'a', size: 11 })).not.toBe(createJobId({ ...job, path: 'a1', size: 1 }))
  })
})
