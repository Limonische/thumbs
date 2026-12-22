const SCALE = 'scale=640:-2'
const MEASURE = [
  'trim=end_frame=1',
  `${SCALE}:out_range=full`,
  'format=yuv420p',
  'signalstats',
  'entropy',
  'metadata=print:file=-',
]

export type FrameParameters = {
  videoPath: string
  outputPath: string
  startSeconds: number
  isKeyFrameOnly: boolean
}

const createParameters = (inputOptions: string[], videoPath: string, filters: string[], outputPath: string) => [
  '-nostdin',
  '-loglevel',
  'error',
  ...inputOptions,
  '-i',
  `file:${videoPath}`,
  '-frames:v',
  '1',
  '-abort_on',
  'empty_output',
  '-vf',
  filters.join(','),
  '-y',
  `file:${outputPath}`,
]

export const createDurationParameters = (videoPath: string) => [
  '-loglevel',
  'error',
  '-show_entries',
  'format=duration',
  '-of',
  'default=noprint_wrappers=1:nokey=1',
  `file:${videoPath}`,
]

export const createFrameParameters = ({ videoPath, outputPath, startSeconds, isKeyFrameOnly }: FrameParameters) =>
  createParameters(
    [...(isKeyFrameOnly ? ['-skip_frame', 'nokey'] : []), '-ss', startSeconds.toFixed(3)],
    videoPath,
    MEASURE,
    outputPath,
  )

export const createFirstImageParameters = (videoPath: string, outputPath: string) =>
  createParameters([], videoPath, [SCALE, 'thumbnail'], outputPath)
