import type { ThumbnailImage } from '#src/features/thumbnail/ThumbnailProcessInterface'

const SINGLE_FRAME = 'trim=end_frame=1'

const MEASURE = [
  SINGLE_FRAME,
  'scale=640:-2:out_range=full',
  'format=yuv420p',
  'signalstats',
  'entropy',
  'metadata=print:file=-',
]

export type FrameParameters = {
  videoPath: string
  images: ThumbnailImage[]
  startSeconds: number
  isKeyFrameOnly: boolean
}

const createParameters = (inputOptions: string[], videoPath: string, outputs: string[][]) => [
  '-nostdin',
  '-loglevel',
  'error',
  '-y',
  '-abort_on',
  'empty_output',
  ...inputOptions,
  '-i',
  `file:${videoPath}`,
  ...outputs.flat(),
]

// Not "-2" for the height, because that ignores pixels that are not square, as on DVDs.
const createScale = (width: number) => `scale=${width}:trunc(ow/dar/2+0.5)*2:out_range=full,setsar=1`

const createOutput = (filters: string[], target: string[]) => ['-frames:v', '1', '-vf', filters.join(','), ...target]

const createImage = (filters: string[], path: string) => createOutput(filters, ['-update', '1', `file:${path}`])

export const createDurationParameters = (videoPath: string) => [
  '-loglevel',
  'error',
  '-show_entries',
  'format=duration',
  '-of',
  'default=noprint_wrappers=1:nokey=1',
  `file:${videoPath}`,
]

export const createFrameParameters = ({ videoPath, images, startSeconds, isKeyFrameOnly }: FrameParameters) =>
  createParameters([...(isKeyFrameOnly ? ['-skip_frame', 'nokey'] : []), '-ss', startSeconds.toFixed(3)], videoPath, [
    createOutput(MEASURE, ['-an', '-f', 'null', '-']),
    ...images.map(({ width, path }) => createImage([SINGLE_FRAME, createScale(width), 'format=yuv420p'], path)),
  ])

export const createFallbackParameters = (videoPath: string, images: ThumbnailImage[]) => {
  const largestWidth = Math.max(...images.map(({ width }) => width))
  const chooseFrame = ['framestep=4', `scale=${largestWidth}:-2`, 'thumbnail=25']

  return createParameters(
    [],
    videoPath,
    images.map(({ width, path }) => createImage([...chooseFrame, createScale(width)], path)),
  )
}
