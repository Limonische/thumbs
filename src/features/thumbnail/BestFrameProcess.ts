import { rename } from 'node:fs/promises'

import {
  createDurationParameters,
  createFallbackParameters,
  createFrameParameters,
} from '#src/features/thumbnail/ffmpegParameters'
import type { FfmpegPaths } from '#src/features/thumbnail/FfmpegProcess'
import FfmpegProcess, { KILLED_EXIT_CODE } from '#src/features/thumbnail/FfmpegProcess'
import { parseFrameStatistics, scoreFrame } from '#src/features/thumbnail/scoreFrame'
import type ThumbnailProcessInterface from '#src/features/thumbnail/ThumbnailProcessInterface'
import type { StartThumbnailProcess } from '#src/features/thumbnail/ThumbnailProcessInterface'
import { IMAGE_EXTENSION } from '#src/infrastructure/storage/imageFormat'

const SPOTS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]

export type FrameSearchOptions = {
  maxSearchMs: number
}

type Frame = {
  path: string
  score: number
}

export default class BestFrameProcess implements ThumbnailProcessInterface {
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
    const bestFrame = Number.isNaN(durationSeconds) ? null : await this.findBestFrame(durationSeconds)

    if (!bestFrame || this.isKilled) return await this.run(createFallbackParameters(this.videoPath, this.outputPath))

    await rename(bestFrame.path, this.outputPath)

    return 0
  }

  private async findBestFrame(durationSeconds: number) {
    const deadline = performance.now() + this.options.maxSearchMs
    let best: Frame | null = null
    let isKeyFrameOnly = true

    for (const spot of SPOTS) {
      const startSeconds = durationSeconds * spot
      let frame = await this.saveFrame(startSeconds, isKeyFrameOnly)

      if (!frame && isKeyFrameOnly) {
        isKeyFrameOnly = false
        frame = await this.saveFrame(startSeconds, isKeyFrameOnly)
      }

      if (frame && frame.score > (best?.score ?? -1)) best = frame

      if (performance.now() >= deadline) break
    }

    return best
  }

  private async saveFrame(startSeconds: number, isKeyFrameOnly: boolean): Promise<Frame | null> {
    const path = `${this.outputPath}-${startSeconds}.${IMAGE_EXTENSION}`
    const parameters = createFrameParameters({
      videoPath: this.videoPath,
      outputPath: path,
      startSeconds,
      isKeyFrameOnly,
    })

    if ((await this.run(parameters)) !== 0) return null

    const statistics = parseFrameStatistics(this.current.getStdout())

    return statistics && { path, score: scoreFrame(statistics) }
  }

  private async run(parameters: string[]) {
    if (this.isKilled) return KILLED_EXIT_CODE

    this.current = new FfmpegProcess(this.paths.ffmpegPath, parameters)

    return await this.current.waitForCompletion()
  }
}

export const createBestFrameStarter =
  (paths: FfmpegPaths, options: FrameSearchOptions): StartThumbnailProcess =>
  (videoPath, outputPath) =>
    new BestFrameProcess(paths, options, videoPath, outputPath)
