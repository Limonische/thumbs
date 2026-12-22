import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { ListObjectsV2Command } from '@aws-sdk/client-s3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'
import { createDatabase } from '#src/modules/database/createDatabase'
import { attempts } from '#src/modules/database/Database.schema'
import type { StartedS3 } from '#test/containers'
import { S3_CREDENTIALS, startS3 } from '#test/containers'
import { createProxy } from '#test/integration/createProxy'
import { FAKE_FFMPEG_PATH, startCli } from '#test/integration/runCli'

const BUCKET = 'thumbnails'
const VIDEO_COUNT = 10

describe('storage outage', () => {
  let s3: StartedS3
  let folder: string

  beforeAll(async () => {
    s3 = await startS3(BUCKET)
    folder = await mkdtemp(join(tmpdir(), 'thumbs-outage-'))
    await mkdir(join(folder, 'videos'))

    for (let index = 0; index < VIDEO_COUNT; index++) await writeFile(join(folder, 'videos', `${index}.mp4`), 'video')
  })

  afterAll(async () => {
    await s3.stop()
    await rm(folder, { recursive: true })
  })

  const countThumbnails = async () => (await s3.client.send(new ListObjectsV2Command({ Bucket: BUCKET }))).KeyCount ?? 0

  it('waits for S3 to return without failing any video or using up attempts', async () => {
    const proxy = await createProxy(s3.host, s3.port)
    const { completion } = startCli(['run', 'videos'], {
      cwd: folder,
      env: {
        ...S3_CREDENTIALS,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: BUCKET,
        S3_ENDPOINT: proxy.url,
        S3_FORCE_PATH_STYLE: 'true',
        FFMPEG_PATH: FAKE_FFMPEG_PATH,
        FAKE_FFMPEG_SECONDS: '0.2',
        CONCURRENCY: '2',
      },
    })

    await expect.poll(countThumbnails, { timeout: 15_000, interval: 20 }).toBeGreaterThan(0)
    proxy.interrupt()
    await sleep(2_000)
    expect(await countThumbnails()).toBeLessThan(VIDEO_COUNT)
    proxy.restore()

    const { exitCode, stdout, stderr } = await completion

    expect(stdout).toContain(`${VIDEO_COUNT} generated, 0 failed`)
    expect(exitCode).toBe(0)
    expect(stderr).toContain('Waiting for an outage to end')
    expect(await countThumbnails()).toBe(VIDEO_COUNT)

    const connection = await createDatabase({ dataDir: join(folder, '.thumbs', 'database') })
    const results = (await connection.database.select().from(attempts)).map(({ result }) => result)

    await connection.close()
    proxy.close()

    expect(results).toEqual(Array.from({ length: VIDEO_COUNT }, () => AttemptResult.SUCCEEDED))
  })
})
