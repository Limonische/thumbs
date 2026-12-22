import type { FfmpegPaths } from '#src/modules/thumbnail/Ffmpeg.process'
import FfmpegProcess, { KILLED_EXIT_CODE } from '#src/modules/thumbnail/Ffmpeg.process'
import type ThumbnailProcessInterface from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'
import type { StartThumbnailProcess } from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'

const START_RATIO = 0.1

const createProbeParameters = (videoPath: string) => [
  '-loglevel',
  'error',
  '-show_entries',
  'format=duration',
  '-of',
  'default=noprint_wrappers=1:nokey=1',
  `file:${videoPath}`,
]

const createParameters = (videoPath: string, outputPath: string, startSeconds: number) => [
  '-nostdin',
  '-loglevel',
  'error',
  '-abort_on',
  'empty_output',
  '-y',
  ...(startSeconds ? ['-ss', startSeconds.toFixed(3)] : []),
  '-i',
  `file:${videoPath}`,
  '-vf',
  'scale=640:-2,thumbnail',
  '-frames:v',
  '1',
  `file:${outputPath}`,
]

export default class ThumbnailProcess implements ThumbnailProcessInterface {
  private readonly completion: Promise<number>
  private current: FfmpegProcess
  private isKilled = false

  constructor(
    private readonly ffmpegPath: string,
    ffprobePath: string,
    private readonly videoPath: string,
    private readonly outputPath: string,
  ) {
    this.current = new FfmpegProcess(ffprobePath, createProbeParameters(videoPath))
    this.completion = this.createImage(this.current)
  }

  public kill() {
    this.isKilled = true
    this.current.kill()
  }

  public async waitForCompletion() {
    return await this.completion
  }

  public getStderr() {
    return this.current.getStderr()
  }

  private async createImage(probe: FfmpegProcess) {
    await probe.waitForCompletion()

    const durationSeconds = Number.parseFloat(probe.getStdout()) || 0
    const startSeconds = durationSeconds * START_RATIO
    const exitCode = await this.extractFrame(startSeconds)

    return exitCode && startSeconds ? await this.extractFrame(0) : exitCode
  }

  private async extractFrame(startSeconds: number) {
    if (this.isKilled) return KILLED_EXIT_CODE

    this.current = new FfmpegProcess(this.ffmpegPath, createParameters(this.videoPath, this.outputPath, startSeconds))

    return await this.current.waitForCompletion()
  }
}

export const createFfmpegStarter =
  ({ ffmpegPath, ffprobePath }: FfmpegPaths): StartThumbnailProcess =>
  (videoPath, outputPath) =>
    new ThumbnailProcess(ffmpegPath, ffprobePath, videoPath, outputPath)
