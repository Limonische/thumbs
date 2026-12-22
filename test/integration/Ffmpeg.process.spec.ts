import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import PermanentException from '#src/common/exceptions/Permanent.exception'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import GenerationTimeoutException from '#src/modules/thumbnail/exceptions/GenerationTimeout.exception'
import { assertFfmpegAvailable, createFfmpegStarter } from '#src/modules/thumbnail/Ffmpeg.process'
import ThumbnailGenerator from '#src/modules/thumbnail/Thumbnail.generator'
import {
  createAudio,
  createCorruptVideo,
  createTruncatedVideo,
  createVideo,
  getImageSize,
} from '#test/integration/createSamples'

const { signal } = new AbortController()

describe.concurrent('ffmpeg', () => {
  let folder: string

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-ffmpeg-'))
  })

  afterAll(async () => {
    await rm(folder, { recursive: true })
  })

  const createGenerator = (timeoutMs = 30_000) => {
    const stuck = new StuckOperationsTracker(4)

    return new ThumbnailGenerator(createFfmpegStarter('ffmpeg'), stuck, { timeoutMs, killGraceMs: 5_000 })
  }

  it.each([
    ['landscape.mp4', { size: '1280x720' }, 360],
    ['portrait.mp4', { size: '360x640' }, 1_138],
    ['short.mp4', { duration: 0.2 }, 480],
    ['od:d -name.mp4', {}, 480],
  ])('creates a JPEG 640 pixels wide for %s', async (name, options, height) => {
    const path = join(folder, name)

    await createVideo(path, options)

    const thumbnail = await createGenerator().generate(path, signal)

    expect(await getImageSize(thumbnail.filePath)).toEqual({ codec: 'mjpeg', width: 640, height })
    await thumbnail.dispose()
  })

  it.each<[string, (path: string) => Promise<void>]>([
    ['corrupt.mp4', createCorruptVideo],
    ['truncated.mp4', createTruncatedVideo],
    ['empty.mp4', path => writeFile(path, '')],
    ['audio.mp4', createAudio],
  ])('reports %s as a permanent failure', async (name, create) => {
    const path = join(folder, name)

    await create(path)
    await expect(createGenerator().generate(path, signal)).rejects.toThrow(PermanentException)
  })

  it('reports a missing video as an ordinary failure', async () => {
    const generating = createGenerator().generate(join(folder, 'missing.mp4'), signal)

    await expect(generating).rejects.toThrow('No such file or directory')
    await expect(generating).rejects.not.toThrow(PermanentException)
  })

  it('stops a process that takes too long', async () => {
    const path = join(folder, 'slow.mp4')

    await createVideo(path, { size: '1280x720' })
    await expect(createGenerator(1).generate(path, signal)).rejects.toThrow(GenerationTimeoutException)
  })

  it('survives when no file handles are left to start a process', async () => {
    const script = `
      import { openSync } from 'node:fs'
      import { createFfmpegStarter } from '#src/modules/thumbnail/Ffmpeg.process'

      process.stdout.write('')

      try {
        for (;;) openSync('/dev/null', 'r')
      } catch {
        await createFfmpegStarter('ffmpeg')('a.mp4', 'a.jpg').waitForCompletion().catch(error => {
          console.log(error.code)
        })
      }
    `

    const running = promisify(execFile)('/bin/sh', [
      '-c',
      'ulimit -n 100 && exec "$0" --input-type=module --eval "$1"',
      process.execPath,
      script,
    ])

    await expect(running).resolves.toMatchObject({ stdout: 'EMFILE\n' })
  })

  it('checks that ffmpeg is installed', async () => {
    await expect(assertFfmpegAvailable('ffmpeg')).resolves.toBeUndefined()
    await expect(assertFfmpegAvailable('/missing/ffmpeg')).rejects.toThrow(ConfigurationException)
    await expect(assertFfmpegAvailable('false')).rejects.toThrow(ConfigurationException)
  })
})
