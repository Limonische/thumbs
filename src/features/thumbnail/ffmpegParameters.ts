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

const createOutput = (filters: string[], target: string[]) => ['-frames:v', '1', '-vf', filters.join(','), ...target]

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
    createOutput(MEASURE, ['-f', 'null', '-']),
    ...images.map(({ width, path }) =>
      createOutput([SINGLE_FRAME, `scale=${width}:-2:out_range=full`, 'format=yuv420p'], [`file:${path}`]),
    ),
  ])

export const createFallbackParameters = (videoPath: string, images: ThumbnailImage[]) => {
  const largestWidth = Math.max(...images.map(({ width }) => width))
  const chooseFrame = ['framestep=4', `scale=${largestWidth}:-2`, 'thumbnail=25']

  return createParameters(
    [],
    videoPath,
    images.map(({ width, path }) => createOutput([...chooseFrame, `scale=${width}:-2`], [`file:${path}`])),
  )
}
