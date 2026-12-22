import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { settlesWithin } from '#src/common/utils/waiting'
import type StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'
import { IMAGE_EXTENSION } from '#src/modules/storage/ImageFormat.constant'
import { cleanErrorOutput, findDiskError, findPermanentError, getLastLine } from '#src/modules/thumbnail/ffmpegErrors'
import GenerationFailedException from '#src/modules/thumbnail/GenerationFailed.exception'
import GenerationTimeoutException from '#src/modules/thumbnail/GenerationTimeout.exception'
import type ThumbnailProcessInterface from '#src/modules/thumbnail/ThumbnailProcess.interface'
import type { StartThumbnailProcess } from '#src/modules/thumbnail/ThumbnailProcess.interface'
import UnusableVideoException from '#src/modules/thumbnail/UnusableVideo.exception'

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
    const folder = await this.createFolder()
    const filePath = join(folder, `thumbnail.${IMAGE_EXTENSION}`)
    const dispose = () => rm(folder, { recursive: true, force: true })

    try {
      await this.createImage(videoPath, filePath, signal)
    } catch (error) {
      await dispose()

      throw error
    }

    return { filePath, dispose }
  }

  private async createFolder() {
    try {
      return await mkdtemp(join(tmpdir(), this.options.temporaryPrefix ?? 'thumbs-'))
    } catch (cause) {
      throw this.createFolderOutage(cause)
    }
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
    const completion = process.waitForCompletion().catch((cause: unknown) => {
      throw new UnavailableException('Cannot start ffmpeg', { cause })
    })

    try {
      if (await settlesWithin(completion, this.options.timeoutMs, signal)) return await completion
    } catch (error) {
      if (error instanceof InterruptedException) await this.terminate(process, completion)

      throw error
    }

    await this.terminate(process, completion)

    throw new GenerationTimeoutException(cleanErrorOutput(process.getStderr()))
  }

  private async terminate(process: ThumbnailProcessInterface, completion: Promise<number>) {
    process.kill()

    if (!(await settlesWithin(completion, this.options.killGraceMs))) this.stuck.track(completion)
  }

  private createFolderOutage(cause: unknown) {
    return new UnavailableException(`Cannot use the temporary folder ${tmpdir()}`, { cause })
  }

  private createFailure(exitCode: number, errorOutput: string) {
    const diskError = findDiskError(errorOutput)

    if (diskError) return this.createFolderOutage(new Error(diskError))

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
