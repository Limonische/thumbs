const SCALE = 'scale=640:-2'
const MEASURE = [
  'trim=end_frame=1',
  `${SCALE}:out_range=full`,
  'format=yuv420p',
  'signalstats',
  'entropy',
  'metadata=print:file=-',
]

const createInput = (videoPath: string, startSeconds?: number) => [
  '-nostdin',
  '-loglevel',
  'error',
  ...(startSeconds === undefined ? [] : ['-ss', startSeconds.toFixed(3)]),
  '-i',
  `file:${videoPath}`,
  '-frames:v',
  '1',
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

export const createMeasureParameters = (videoPath: string, startSeconds: number) => [
  ...createInput(videoPath, startSeconds),
  '-an',
  '-vf',
  MEASURE.join(','),
  '-f',
  'null',
  '-',
]

export const createImageParameters = (videoPath: string, outputPath: string, startSeconds?: number) => [
  ...createInput(videoPath, startSeconds),
  '-abort_on',
  'empty_output',
  '-vf',
  startSeconds === undefined ? `${SCALE},thumbnail` : SCALE,
  '-y',
  `file:${outputPath}`,
]
