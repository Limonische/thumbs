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
import type { StartThumbnailProcess, ThumbnailImage } from '#src/features/thumbnail/ThumbnailProcessInterface'
import { IMAGE_EXTENSION } from '#src/infrastructure/storage/imageFormat'

const SPOTS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]

export type FrameSearchOptions = {
  maxSearchMs: number
}

type Frame = {
  startSeconds: number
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
    private readonly images: ThumbnailImage[],
  ) {
    this.current = new FfmpegProcess(paths.ffprobePath, createDurationParameters(videoPath))
    this.completion = this.createImages(this.current)
  }

  public kill() {
    this.isKilled = true
    this.current.kill()
  }

  public async waitForCompletion() {
    return this.completion
  }

  public getStderr() {
    return this.current.stderr
  }

  private async createImages(probe: FfmpegProcess) {
    await probe.completion

    const durationSeconds = Number.parseFloat(probe.stdout)
    const bestFrame = Number.isNaN(durationSeconds) ? null : await this.findBestFrame(durationSeconds)

    if (!bestFrame || this.isKilled) return this.run(createFallbackParameters(this.videoPath, this.images))

    for (const { path } of this.images) await rename(this.getFramePath(path, bestFrame.startSeconds), path)

    return 0
  }

  private async findBestFrame(durationSeconds: number) {
    const deadline = performance.now() + this.options.maxSearchMs
    let best: Frame | null = null
    let isKeyFrameOnly = true

    for (const spot of SPOTS) {
      const startSeconds = durationSeconds * spot
      let frame = await this.saveFrame(startSeconds, isKeyFrameOnly, deadline)

      if (!frame && isKeyFrameOnly) {
        isKeyFrameOnly = false
        frame = await this.saveFrame(startSeconds, isKeyFrameOnly, deadline)
      }

      if (frame && frame.score > (best?.score ?? -1)) best = frame

      if (performance.now() >= deadline) break
    }

    return best
  }

  private async saveFrame(startSeconds: number, isKeyFrameOnly: boolean, deadline: number): Promise<Frame | null> {
    const timeoutMs = Math.ceil(deadline - performance.now())

    if (timeoutMs <= 0) return null

    const images = this.images.map(({ width, path }) => ({ width, path: this.getFramePath(path, startSeconds) }))
    const parameters = createFrameParameters({ videoPath: this.videoPath, images, startSeconds, isKeyFrameOnly })

    if ((await this.run(parameters, timeoutMs)) !== 0) return null

    const statistics = parseFrameStatistics(this.current.stdout)

    return statistics && { startSeconds, score: scoreFrame(statistics) }
  }

  private getFramePath(path: string, startSeconds: number) {
    return `${path}-${startSeconds}.${IMAGE_EXTENSION}`
  }

  private async run(parameters: string[], timeoutMs?: number) {
    if (this.isKilled) return KILLED_EXIT_CODE

    this.current = new FfmpegProcess(this.paths.ffmpegPath, parameters, timeoutMs)

    return this.current.completion
  }
}

export const createBestFrameStarter =
  (paths: FfmpegPaths, options: FrameSearchOptions): StartThumbnailProcess =>
  (videoPath, images) =>
    new BestFrameProcess(paths, options, videoPath, images)
