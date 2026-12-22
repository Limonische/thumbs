import { expect, it } from 'vitest'

import { createThumbnailKey } from '#src/common/utils/createThumbnailKey'

it('mirrors the source path and keeps the original extension', () => {
  expect(createThumbnailKey('trips/a.mp4')).toBe('trips/a.mp4.jpg')
})
