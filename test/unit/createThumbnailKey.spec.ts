import { expect, it } from 'vitest'

import { createThumbnailKey } from '#src/infrastructure/storage/createThumbnailKey'

it('mirrors the source path, keeps the original extension and adds the width', () => {
  expect(createThumbnailKey('trips/a.mp4', 640)).toBe('trips/a.mp4.640.jpg')
})
