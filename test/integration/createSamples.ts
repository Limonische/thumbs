import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type SampleOptions = {
  size?: string
  duration?: number
  pixelRatio?: string
}

export const createVideo = async (
  path: string,
  { size = '320x240', duration = 1, pixelRatio = '1/1' }: SampleOptions = {},
) => {
  const source = `testsrc2=size=${size}:rate=25:duration=${duration},setsar=${pixelRatio}`

  await run('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', `file:${path}`])
}

const SCENES = {
  black: 'color=black',
  plainRed: 'color=red',
  detailedBlue: 'testsrc2',
}

export type Scene = [name: keyof typeof SCENES, seconds: number]

export const createVideoWithScenes = async (path: string, scenes: Scene[], encoding: string[] = []) => {
  const inputs = scenes.flatMap(([name, seconds]) => [
    '-f',
    'lavfi',
    '-i',
    `${SCENES[name]}${name === 'detailedBlue' ? '=' : ':'}size=320x240:rate=25:duration=${seconds}`,
  ])
  const parts = scenes.map(([name], index) =>
    name === 'detailedBlue' ? `[${index}]colorchannelmixer=rr=0.3:gg=0.3[p${index}]` : `[${index}]null[p${index}]`,
  )
  const labels = scenes.map((_, index) => `[p${index}]`).join('')

  await run('ffmpeg', [
    '-loglevel',
    'error',
    '-y',
    ...inputs,
    '-filter_complex',
    `${parts.join(';')};${labels}concat=n=${scenes.length}:v=1`,
    '-pix_fmt',
    'yuv420p',
    ...encoding,
    `file:${path}`,
  ])
}

export const createVideoWithUnknownAudio = async (path: string, scenes: Scene[]) => {
  const silentPath = `${path}.mp4`

  await createVideoWithScenes(silentPath, scenes)
  await run('ffmpeg', [
    ...['-loglevel', 'error', '-i', silentPath, '-f', 'lavfi', '-i', 'sine', '-shortest'],
    ...['-c:v', 'copy', '-c:a', 'aac', path],
  ])
  await writeFile(path, (await readFile(path, 'latin1')).replace('A_AAC', 'A_XYZ'), 'latin1')
}

export type FlickeringOptions = {
  duration: number
  blueInterval: number
  encoding?: string[]
}

export const createFlickeringVideo = async (
  path: string,
  { duration, blueInterval, encoding = [] }: FlickeringOptions,
) => {
  const otherFramesRed = `drawbox=color=red:thickness=fill:enable='mod(n,${blueInterval})'`

  await run('ffmpeg', [
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=320x240:rate=25:duration=${duration},colorchannelmixer=rr=0.3:gg=0.3,${otherFramesRed}`,
    '-pix_fmt',
    'yuv420p',
    ...encoding,
    `file:${path}`,
  ])
}

export const createVideoWithWrongDuration = async (path: string) => {
  await createVideo(path, { size: '640x480', duration: 60 })

  const content = await readFile(path)

  await writeFile(path, content.subarray(0, content.length * 0.05))
}

export const createVideoWithoutDuration = async (path: string, duration = 2) => {
  await createVideo(path, { duration })
  await run('/bin/sh', [
    '-c',
    'ffmpeg -loglevel error -i "$0" -c copy -f matroska -live 1 - > "$0.tmp" && mv "$0.tmp" "$0"',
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

const readBrightness = async (path: string) => {
  const { stdout } = await run(
    'ffmpeg',
    ['-loglevel', 'error', '-i', path, '-vf', 'scale=32:32', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { encoding: 'buffer' },
  )

  return [...stdout]
}

export const getDifference = async (firstPath: string, secondPath: string) => {
  const [first, second] = await Promise.all([readBrightness(firstPath), readBrightness(secondPath)])
  const differences = first.map((value, index) => Math.abs(value - (second[index] ?? 0)))

  return differences.reduce((sum, difference) => sum + difference, 0) / differences.length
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
