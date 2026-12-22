import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type SampleOptions = {
  size?: string
  duration?: number
}

export const createVideo = async (path: string, { size = '320x240', duration = 1 }: SampleOptions = {}) => {
  const source = `testsrc2=size=${size}:rate=25:duration=${duration}`

  await run('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', `file:${path}`])
}

export const createVideoWithIntro = async (path: string, introSeconds: number, seconds: number) => {
  const createPart = (color: string, duration: number) => [
    '-f',
    'lavfi',
    '-i',
    `color=${color}:size=320x240:rate=25:duration=${duration}`,
  ]

  await run('ffmpeg', [
    '-loglevel',
    'error',
    '-y',
    ...createPart('red', introSeconds),
    ...createPart('blue', seconds - introSeconds),
    '-filter_complex',
    'concat=n=2:v=1',
    '-pix_fmt',
    'yuv420p',
    `file:${path}`,
  ])
}

export const createVideoWithWrongDuration = async (path: string) => {
  await createVideo(path, { size: '640x480', duration: 60 })

  const content = await readFile(path)

  await writeFile(path, content.subarray(0, content.length * 0.05))
}

export const createVideoWithoutDuration = async (path: string) => {
  await createVideo(path, { duration: 2 })
  await run('/bin/sh', [
    '-c',
    'ffmpeg -loglevel error -i "$0" -c copy -f matroska - > "$0.tmp" && mv "$0.tmp" "$0"',
    path,
  ])
}

export const createAudio = async (path: string) => {
  await run('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=1', `file:${path}`])
}

export const createTruncatedVideo = async (path: string) => {
  await createVideo(path)

  const content = await readFile(path)

  await writeFile(path, content.subarray(0, content.length / 2))
}

export const createCorruptVideo = async (path: string) => {
  await writeFile(path, Buffer.alloc(20_000, 'not a video'))
}

export const getMainColor = async (path: string) => {
  const { stdout } = await run(
    'ffmpeg',
    ['-loglevel', 'error', '-i', path, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer' },
  )
  const [red = 0, , blue = 0] = stdout

  return red > blue ? 'red' : 'blue'
}

export const getImageSize = async (path: string) => {
  const { stdout } = await run('ffprobe', [
    '-loglevel',
    'error',
    '-show_entries',
    'stream=codec_name,width,height',
    '-of',
    'csv=p=0',
    path,
  ])
  const [codec, width, height] = stdout.trim().split(',')

  return { codec, width: Number(width), height: Number(height) }
}
