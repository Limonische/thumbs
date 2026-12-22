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
