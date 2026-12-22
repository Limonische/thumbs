import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { settlesWithin } from '#src/common/utils/settlesWithin'
import GenerationFailedException from '#src/modules/thumbnail/exceptions/GenerationFailed.exception'
import GenerationTimeoutException from '#src/modules/thumbnail/exceptions/GenerationTimeout.exception'
import UnusableVideoException from '#src/modules/thumbnail/exceptions/UnusableVideo.exception'
import type ThumbnailProcessInterface from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'
import type { StartThumbnailProcess } from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'
import { cleanErrorOutput, findPermanentError, getLastLine } from '#src/modules/thumbnail/utils/errorOutput'

export type ThumbnailGeneratorOptions = {
  timeoutMs: number
  killGraceMs: number
  temporaryPrefix?: string
}

export type GeneratedThumbnail = {
  filePath: string
  dispose: () => Promise<void>
}

export default class ThumbnailGenerator {
  constructor(
    private readonly startProcess: StartThumbnailProcess,
    private readonly stuck: StuckOperationsTracker,
    private readonly options: ThumbnailGeneratorOptions,
  ) {}

  public async generate(videoPath: string, signal: AbortSignal): Promise<GeneratedThumbnail> {
    const folder = await mkdtemp(join(tmpdir(), this.options.temporaryPrefix ?? 'thumbs-'))
    const filePath = join(folder, 'thumbnail.jpg')
    const dispose = () => rm(folder, { recursive: true, force: true })

    try {
      await this.createImage(videoPath, filePath, signal)
    } catch (error) {
      await dispose()

      throw error
    }

    return { filePath, dispose }
  }

  private async createImage(videoPath: string, filePath: string, signal: AbortSignal) {
    if (signal.aborted) throw new InterruptedException()

    const process = this.startProcess(videoPath, filePath)
    const exitCode = await this.waitForExit(process, signal)
    const errorOutput = cleanErrorOutput(process.getStderr())

    if (exitCode !== 0) throw this.createFailure(exitCode, errorOutput)

    if (!(await this.hasContent(filePath))) {
      throw new GenerationFailedException('ffmpeg did not produce an image', errorOutput)
    }
  }

  private async waitForExit(process: ThumbnailProcessInterface, signal: AbortSignal) {
    const completion = process.waitForCompletion()

    try {
      if (await settlesWithin(completion, this.options.timeoutMs, signal)) return await completion
    } catch (error) {
      if (error instanceof InterruptedException) await this.terminate(process, completion)

      throw error
    }

    await this.terminate(process, completion)

    throw new GenerationTimeoutException()
  }

  private async terminate(process: ThumbnailProcessInterface, completion: Promise<number>) {
    process.kill()

    if (!(await settlesWithin(completion, this.options.killGraceMs))) this.stuck.track(completion)
  }

  private createFailure(exitCode: number, errorOutput: string) {
    const permanentError = findPermanentError(errorOutput)

    if (permanentError) return new UnusableVideoException(permanentError, errorOutput)

    return new GenerationFailedException(getLastLine(errorOutput) || `ffmpeg exited with code ${exitCode}`, errorOutput)
  }

  private async hasContent(filePath: string) {
    try {
      return (await stat(filePath)).size > 0
    } catch {
      return false
    }
  }
}
