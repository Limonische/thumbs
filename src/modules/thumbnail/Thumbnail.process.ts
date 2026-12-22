import type { FfmpegPaths } from '#src/modules/thumbnail/Ffmpeg.process'
import FfmpegProcess, { KILLED_EXIT_CODE } from '#src/modules/thumbnail/Ffmpeg.process'
import type ThumbnailProcessInterface from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'
import type { StartThumbnailProcess } from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'
import {
  createDurationParameters,
  createImageParameters,
  createMeasureParameters,
} from '#src/modules/thumbnail/utils/ffmpegParameters'
import { parseFrameStatistics, scoreFrame } from '#src/modules/thumbnail/utils/scoreFrame'

const SPOTS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]

export type FrameSearchOptions = {
  maxSearchMs: number
}

export default class ThumbnailProcess implements ThumbnailProcessInterface {
  private readonly completion: Promise<number>
  private current: FfmpegProcess
  private isKilled = false

  constructor(
    private readonly paths: FfmpegPaths,
    private readonly options: FrameSearchOptions,
    private readonly videoPath: string,
    private readonly outputPath: string,
  ) {
    this.current = new FfmpegProcess(paths.ffprobePath, createDurationParameters(videoPath))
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

    const durationSeconds = Number.parseFloat(probe.getStdout())
    const bestSpot = Number.isNaN(durationSeconds) ? undefined : await this.findBestSpot(durationSeconds)

    if (bestSpot !== undefined && (await this.extractFrame(bestSpot)) === 0) return 0

    return await this.extractFrame()
  }

  private async findBestSpot(durationSeconds: number) {
    const deadline = performance.now() + this.options.maxSearchMs
    let best: { startSeconds: number; score: number } | undefined

    for (const spot of SPOTS) {
      const startSeconds = durationSeconds * spot
      const score = await this.measureFrame(startSeconds)

      if (score !== null && score > (best?.score ?? -1)) best = { startSeconds, score }

      if (performance.now() >= deadline) break
    }

    return best?.startSeconds
  }

  private async measureFrame(startSeconds: number) {
    await this.run(createMeasureParameters(this.videoPath, startSeconds))

    const statistics = parseFrameStatistics(this.current.getStdout())

    return statistics && scoreFrame(statistics)
  }

  private async extractFrame(startSeconds?: number) {
    return await this.run(createImageParameters(this.videoPath, this.outputPath, startSeconds))
  }

  private async run(parameters: string[]) {
    if (this.isKilled) return KILLED_EXIT_CODE

    this.current = new FfmpegProcess(this.paths.ffmpegPath, parameters)

    return await this.current.waitForCompletion()
  }
}

export const createFfmpegStarter =
  (paths: FfmpegPaths, options: FrameSearchOptions): StartThumbnailProcess =>
  (videoPath, outputPath) =>
    new ThumbnailProcess(paths, options, videoPath, outputPath)
