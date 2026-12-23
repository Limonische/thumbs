import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { ListObjectsV2Command } from '@aws-sdk/client-s3'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import AttemptResult from '#src/infrastructure/database/AttemptResult'
import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import { attempts } from '#src/infrastructure/database/schema'
import type { StartedS3 } from '#test/helpers/containers'
import { S3_CREDENTIALS, startS3 } from '#test/helpers/containers'
import { createProxy } from '#test/integration/createProxy'
import { FAKE_FFMPEG_PATH, startCli } from '#test/integration/runCli'

const BUCKET = 'thumbnails'
const VIDEO_COUNT = 10
const THUMBNAIL_COUNT = VIDEO_COUNT * 3

describe('storage outage', () => {
  let s3: StartedS3
  let folder: string

  beforeAll(async () => {
    s3 = await startS3(BUCKET)
  })

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-outage-'))
    await mkdir(join(folder, 'videos'))

    for (let index = 0; index < VIDEO_COUNT; index++) await writeFile(join(folder, 'videos', `${index}.mp4`), 'video')
  })

  afterEach(async () => {
    await rm(folder, { recursive: true })
  })

  afterAll(async () => {
    await s3.stop()
  })

  const countThumbnails = async () => (await s3.client.send(new ListObjectsV2Command({ Bucket: BUCKET }))).KeyCount ?? 0

  const start = (endpoint: string, env: Record<string, string> = {}) =>
    startCli(['run', 'videos'], {
      cwd: folder,
      env: {
        ...S3_CREDENTIALS,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: BUCKET,
        S3_ENDPOINT: endpoint,
        S3_FORCE_PATH_STYLE: 'true',
        FFMPEG_PATH: FAKE_FFMPEG_PATH,
        FAKE_FFMPEG_SECONDS: '0.2',
        CONCURRENCY: '2',
        ...env,
      },
    })

  const listAttempts = async () => {
    const connection = await createDatabaseConnection({ dataDir: join(folder, '.thumbs', 'database') })
    const records = await connection.database.select().from(attempts)

    await connection.close()

    return records.map(({ result }) => result)
  }

  it('waits for S3 to return without failing any video or using up attempts', async () => {
    const proxy = await createProxy(s3.host, s3.port)
    const { completion } = start(proxy.url)

    await expect.poll(countThumbnails, { timeout: 15_000, interval: 20 }).toBeGreaterThan(0)
    proxy.interrupt()
    await sleep(2_000)
    expect(await countThumbnails()).toBeLessThan(THUMBNAIL_COUNT)
    proxy.restore()

    const { exitCode, stdout, stderr } = await completion

    expect(stdout).toContain(`${VIDEO_COUNT} generated, 0 failed`)
    expect(exitCode).toBe(0)
    expect(stderr).toContain('Waiting for an outage to end')
    expect(await countThumbnails()).toBe(THUMBNAIL_COUNT)

    proxy.close()

    expect(await listAttempts()).toEqual(Array.from({ length: VIDEO_COUNT }, () => AttemptResult.SUCCEEDED))
  })

  it('stops in time and records the interruption while S3 does not answer', async () => {
    const proxy = await createProxy(s3.host, s3.port)
    const ffmpegLog = join(folder, 'ffmpeg.log')

    proxy.freeze()

    const { process, completion } = start(proxy.url, { SHUTDOWN_SECONDS: '0.5', FAKE_FFMPEG_LOG: ffmpegLog })

    await expect
      .poll(
        () =>
          access(ffmpegLog).then(
            () => true,
            () => false,
          ),
        { timeout: 15_000 },
      )
      .toBe(true)
    await sleep(1_000)

    const stoppedAt = performance.now()

    process.kill('SIGTERM')

    expect((await completion).exitCode).toBe(130)
    expect(performance.now() - stoppedAt).toBeLessThan(8_000)
    expect(await listAttempts()).toEqual([AttemptResult.INTERRUPTED, AttemptResult.INTERRUPTED])
    proxy.close()
  })
})
