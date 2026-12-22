import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import S3Storage from '#src/infrastructure/storage/S3Storage'
import { describeStorage } from '#test/contract/describeStorage'
import type { StartedS3 } from '#test/helpers/containers'
import { startS3 } from '#test/helpers/containers'

const BUCKET = 'thumbnails'

describe('SeaweedFS', () => {
  let s3: StartedS3

  beforeAll(async () => {
    s3 = await startS3(BUCKET)
  })

  afterAll(async () => {
    await s3.stop()
  })

  describeStorage('S3', () =>
    Promise.resolve({
      storage: new S3Storage(s3.client, { bucket: BUCKET, prefix: 'previews' }),
      read: async key => {
        const { Body } = await s3.client.send(new GetObjectCommand({ Bucket: BUCKET, Key: `previews/${key}` }))

        return (await Body?.transformToString()) ?? ''
      },
    }),
  )

  describe('S3Storage', () => {
    let folder: string
    let filePath: string

    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), 'thumbs-s3-'))
      filePath = join(folder, 'thumbnail.jpg')
      await writeFile(filePath, 'image')
    })

    afterAll(async () => {
      await rm(folder, { recursive: true })
    })

    it('stores thumbnails as JPEG images', async () => {
      await new S3Storage(s3.client, { bucket: BUCKET, prefix: '' }).store('a.jpg', filePath)

      const { ContentType } = await s3.client.send(new HeadObjectCommand({ Bucket: BUCKET, Key: 'a.jpg' }))

      expect(ContentType).toBe('image/jpeg')
    })
  })
})
