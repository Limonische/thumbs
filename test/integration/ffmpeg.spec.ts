import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createBestFrameStarter } from '#src/features/thumbnail/BestFrameProcess'
import { assertFfmpegAvailable } from '#src/features/thumbnail/FfmpegProcess'
import GenerationTimeoutException from '#src/features/thumbnail/GenerationTimeoutException'
import ThumbnailGenerator from '#src/features/thumbnail/ThumbnailGenerator'
import ConfigurationException from '#src/shared/exceptions/ConfigurationException'
import PermanentException from '#src/shared/exceptions/PermanentException'
import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
import type { Scene } from '#test/integration/createSamples'
import {
  createAudio,
  createCorruptVideo,
  createFlickeringVideo,
  createTruncatedVideo,
  createVideo,
  createVideoWithoutDuration,
  createVideoWithScenes,
  createVideoWithUnknownAudio,
  createVideoWithWrongDuration,
  getDifference,
  getImageSize,
  getMainColor,
} from '#test/integration/createSamples'
import { FAKE_FFMPEG_PATH } from '#test/integration/runCli'

const PATHS = { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }
const MAX_SEARCH_MS = 30_000
const WIDTHS = [320, 640, 1_280]
const MAX_SCALING_DIFFERENCE = 2

const setKeyFrameInterval = (frames: number) => ['-g', String(frames), '-sc_threshold', '0']

const { signal } = new AbortController()

describe.concurrent('ffmpeg', () => {
  let folder: string

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-ffmpeg-'))
  })

  afterAll(async () => {
    await rm(folder, { recursive: true })
  })

  const createGenerator = ({ timeoutMs = 30_000, maxSearchMs = MAX_SEARCH_MS, subfolder = '' } = {}) => {
    const stuck = new StuckOperationsTracker(4)

    return new ThumbnailGenerator(createBestFrameStarter(PATHS, { maxSearchMs }), stuck, {
      timeoutMs,
      killGraceMs: 5_000,
      temporaryPrefix: join(basename(folder), subfolder, '/'),
    })
  }

  const generate = async (path: string, { widths = [640], maxSearchMs = MAX_SEARCH_MS } = {}) => {
    const { images } = await createGenerator({ maxSearchMs }).generate(path, widths, signal)

    return images.map(image => image.path)
  }

  const generateOne = async (path: string, options?: { maxSearchMs: number }) => {
    const [image] = await generate(path, options)

    if (!image) throw new Error('No image was generated')

    return image
  }

  it.each([
    ['landscape.mp4', { size: '1280x720' }, [180, 360, 720]],
    ['portrait.mp4', { size: '360x640' }, [568, 1_138, 2_276]],
    ['short.mp4', { duration: 0.2 }, [240, 480, 960]],
    ['widescreen-dvd.mp4', { size: '720x576', pixelRatio: '64/45' }, [180, 360, 720]],
    ['od:d -name.mp4', {}, [240, 480, 960]],
  ])('creates a JPEG in every width for %s', async (name, options, heights) => {
    const path = join(folder, name)

    await createVideo(path, options)

    const images = await generate(path, { widths: WIDTHS })

    expect(await Promise.all(images.map(getImageSize))).toEqual(
      WIDTHS.map((width, index) => ({ codec: 'mjpeg', width, height: heights[index] })),
    )
  })

  it.each<[string, (path: string) => Promise<void>]>([
    ['a chosen frame', path => createVideo(path, { duration: 8 })],
    ['a frame from the start', path => createVideoWithoutDuration(path, 8)],
  ])('shows %s in every width', async (name, create) => {
    const path = join(folder, `${name}.mkv`)

    await create(path)

    const [small = '', medium = '', large = ''] = await generate(path, { widths: WIDTHS })

    expect(await getDifference(small, large)).toBeLessThan(MAX_SCALING_DIFFERENCE)
    expect(await getDifference(medium, large)).toBeLessThan(MAX_SCALING_DIFFERENCE)
  })

  it.each<[string, Scene[]]>([
    [
      'after the intro',
      [
        ['plainRed', 5],
        ['detailedBlue', 55],
      ],
    ],
    [
      'from the only lively scene',
      [
        ['plainRed', 20],
        ['black', 20],
        ['detailedBlue', 5],
        ['plainRed', 15],
      ],
    ],
  ])('picks a frame %s', async (name, scenes) => {
    const path = join(folder, `${name}.mp4`)

    await createVideoWithScenes(path, scenes)

    const image = await generateOne(path)

    expect(await getMainColor(image)).toBe('blue')
  })

  it('looks for the best frame even if the sound cannot be decoded', async () => {
    const path = join(folder, 'unknown-audio.mkv')

    await createVideoWithUnknownAudio(path, [
      ['plainRed', 5],
      ['detailedBlue', 15],
    ])

    const image = await generateOne(path)

    expect(await getMainColor(image)).toBe('blue')
  })

  it('takes a frame from the start when even the first spot takes too long', async () => {
    const path = join(folder, 'slow-spots.mp4')
    const ffmpegPath = join(folder, 'slow-ffmpeg.sh')
    const outputPath = join(folder, 'slow-spots.jpg')

    await createVideo(path)
    await writeFile(
      ffmpegPath,
      '#!/bin/sh\ncase "$*" in *metadata=print*) exec sleep 30 ;; *) exec ffmpeg "$@" ;; esac\n',
      { mode: 0o755 },
    )

    const process = createBestFrameStarter({ ...PATHS, ffmpegPath }, { maxSearchMs: 200 })(path, [
      { width: 640, path: outputPath },
    ])

    expect(await process.waitForCompletion()).toBe(0)
    expect(await getImageSize(outputPath)).toMatchObject({ width: 640 })
  })

  it('uses the best frame so far when the search takes too long', async () => {
    const path = join(folder, 'heavy.mp4')
    const scenes: Scene[] = [
      ['plainRed', 10],
      ['detailedBlue', 20],
    ]

    await createVideoWithScenes(path, scenes, setKeyFrameInterval(25))

    const image = await generateOne(path, { maxSearchMs: 0 })

    expect(await getMainColor(image)).toBe('red')
  })

  it('saves the same frame that it measured', async () => {
    const path = join(folder, 'flickering.mp4')

    await createFlickeringVideo(path, { duration: 3, blueInterval: 2 })

    const image = await generateOne(path)

    expect(await getMainColor(image)).toBe('blue')
  })

  it('looks at key frames, which need the least decoding', async () => {
    const path = join(folder, 'blue-key-frames.mp4')

    await createFlickeringVideo(path, { duration: 11, blueInterval: 50, encoding: setKeyFrameInterval(50) })

    const image = await generateOne(path)

    expect(await getMainColor(image)).toBe('blue')
  })

  it('compares other frames when a clip has only one key frame', async () => {
    const path = join(folder, 'one-key-frame.mp4')
    const scenes: Scene[] = [
      ['plainRed', 5],
      ['detailedBlue', 5],
    ]

    await createVideoWithScenes(path, scenes, setKeyFrameInterval(1_000))

    const image = await generateOne(path)

    expect(await getMainColor(image)).toBe('blue')
  })

  it('decodes each of the 8 frames only once', async () => {
    const path = join(folder, 'counted.mp4')
    const logPath = join(folder, 'runs.log')
    const ffmpegPath = join(folder, 'counting-ffmpeg.sh')

    await writeFile(ffmpegPath, `#!/bin/sh\necho run >> '${logPath}'\nexec ffmpeg "$@"\n`, { mode: 0o755 })
    await createVideoWithScenes(path, [['detailedBlue', 10]], setKeyFrameInterval(10))

    const process = createBestFrameStarter({ ...PATHS, ffmpegPath }, { maxSearchMs: MAX_SEARCH_MS })(
      path,
      WIDTHS.map(width => ({ width, path: join(folder, `counted.${width}.jpg`) })),
    )

    expect(await process.waitForCompletion()).toBe(0)
    expect((await readFile(logPath, 'utf8')).trim().split('\n')).toHaveLength(8)
  })

  it('reports an error when no image can be written', async () => {
    const path = join(folder, 'unwritable.mp4')
    const outputPath = join(folder, 'missing/a.jpg')

    await createVideo(path)

    const process = createBestFrameStarter(PATHS, { maxSearchMs: MAX_SEARCH_MS })(path, [
      { width: 640, path: outputPath },
    ])

    expect(await process.waitForCompletion()).not.toBe(0)
    expect(process.getStderr()).toContain(outputPath)
  })

  it.each<[string, (path: string) => Promise<void>]>([
    ['ends long before its stated duration', createVideoWithWrongDuration],
    ['does not state its duration', createVideoWithoutDuration],
    ['has a single frame', path => createVideo(path, { duration: 0.04 })],
    ['is black throughout', path => createVideoWithScenes(path, [['black', 10]])],
  ])('creates a thumbnail for a video that %s', async (name, create) => {
    const path = join(folder, `${name}.mkv`)

    await create(path)

    const image = await generateOne(path)

    expect(await getImageSize(image)).toMatchObject({ width: 640 })
  })

  it('does not start ffmpeg after it was killed while reading the duration', async () => {
    const outputPath = join(folder, 'killed.jpg')
    const probePath = join(folder, 'slow-ffprobe.sh')

    await writeFile(probePath, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })

    const process = createBestFrameStarter(
      { ffmpegPath: FAKE_FFMPEG_PATH, ffprobePath: probePath },
      { maxSearchMs: MAX_SEARCH_MS },
    )('a.mp4', [{ width: 640, path: outputPath }])

    process.kill()

    expect(await process.waitForCompletion()).toBe(137)
    await expect(access(outputPath)).rejects.toThrow()
  })

  it.each<[string, (path: string) => Promise<void>]>([
    ['corrupt.mp4', createCorruptVideo],
    ['truncated.mp4', createTruncatedVideo],
    ['empty.mp4', path => writeFile(path, '')],
    ['audio.mp4', createAudio],
  ])('reports %s as a permanent failure', async (name, create) => {
    const path = join(folder, name)

    await create(path)
    await expect(createGenerator().generate(path, WIDTHS, signal)).rejects.toThrow(PermanentException)
  })

  it.each<[string, (path: string) => Promise<void>]>([
    ['a chosen frame', createVideo],
    ['a frame from the start', path => createVideoWithoutDuration(path, 1)],
  ])('writes %s into a temporary folder whose name looks like a pattern', async (name, create) => {
    const path = join(folder, `pattern, ${name}.mkv`)

    await create(path)
    await mkdir(join(folder, '%d'), { recursive: true })

    const { images } = await createGenerator({ subfolder: '%d' }).generate(path, WIDTHS, signal)

    expect(images).toHaveLength(WIDTHS.length)
  })

  it('reports a missing video as an ordinary failure', async () => {
    const generating = createGenerator().generate(join(folder, 'missing.mp4'), WIDTHS, signal)

    await expect(generating).rejects.toThrow('No such file or directory')
    await expect(generating).rejects.not.toThrow(PermanentException)
  })

  it('stops a process that takes too long', async () => {
    const path = join(folder, 'slow.mp4')

    await createVideo(path, { size: '1280x720' })
    await expect(createGenerator({ timeoutMs: 1 }).generate(path, WIDTHS, signal)).rejects.toThrow(
      GenerationTimeoutException,
    )
  })

  it('survives when no file handles are left to start a process', async () => {
    const script = `
      import { openSync } from 'node:fs'
      import { createBestFrameStarter } from '#src/features/thumbnail/BestFrameProcess'

      process.stdout.write('')

      try {
        for (;;) openSync('/dev/null', 'r')
      } catch {
        await createBestFrameStarter({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }, { maxSearchMs: 0 })('a.mp4', []).waitForCompletion().catch(error => {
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

  it('checks that ffmpeg and ffprobe are installed', async () => {
    await expect(assertFfmpegAvailable(PATHS)).resolves.toBeUndefined()
    await expect(assertFfmpegAvailable({ ...PATHS, ffmpegPath: '/missing/ffmpeg' })).rejects.toThrow('FFMPEG_PATH')
    await expect(assertFfmpegAvailable({ ...PATHS, ffprobePath: '/missing/ffprobe' })).rejects.toThrow('FFPROBE_PATH')
    await expect(assertFfmpegAvailable({ ...PATHS, ffmpegPath: 'false' })).rejects.toThrow(ConfigurationException)
  })
})
