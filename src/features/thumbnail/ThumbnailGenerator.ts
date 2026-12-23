import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { cleanErrorOutput, findDiskError, findPermanentError, getLastLine } from '#src/features/thumbnail/ffmpegErrors'
import GenerationFailedException from '#src/features/thumbnail/GenerationFailedException'
import GenerationTimeoutException from '#src/features/thumbnail/GenerationTimeoutException'
import type ThumbnailProcessInterface from '#src/features/thumbnail/ThumbnailProcessInterface'
import type { StartThumbnailProcess, ThumbnailImage } from '#src/features/thumbnail/ThumbnailProcessInterface'
import UnusableVideoException from '#src/features/thumbnail/UnusableVideoException'
import { IMAGE_EXTENSION } from '#src/infrastructure/storage/imageFormat'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import type StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
import { settlesWithin } from '#src/shared/utils/waiting'

export type ThumbnailGeneratorOptions = {
  timeoutMs: number
  killGraceMs: number
  temporaryPrefix?: string
}

export type GeneratedThumbnail = {
  images: ThumbnailImage[]
  dispose: () => Promise<void>
}

export default class ThumbnailGenerator {
  constructor(
    private readonly startProcess: StartThumbnailProcess,
    private readonly stuck: StuckOperationsTracker,
    private readonly options: ThumbnailGeneratorOptions,
  ) {}

  public async generate(videoPath: string, widths: number[], signal: AbortSignal): Promise<GeneratedThumbnail> {
    const folder = await this.createFolder()
    const images = widths.map(width => ({ width, path: join(folder, `${width}.${IMAGE_EXTENSION}`) }))
    const dispose = () => rm(folder, { recursive: true, force: true })

    try {
      await this.createImages(videoPath, images, signal)
    } catch (error) {
      await dispose()

      throw error
    }

    return { images, dispose }
  }

  private async createFolder() {
    try {
      return await mkdtemp(join(tmpdir(), this.options.temporaryPrefix ?? 'thumbs-'))
    } catch (cause) {
      throw this.createFolderOutage(cause)
    }
  }

  private async createImages(videoPath: string, images: ThumbnailImage[], signal: AbortSignal) {
    if (signal.aborted) throw new InterruptedException()

    const process = this.startProcess(videoPath, images)
    const exitCode = await this.waitForExit(process, signal)
    const errorOutput = cleanErrorOutput(process.getStderr())

    if (exitCode !== 0) throw this.createFailure(exitCode, errorOutput)

    for (const { path } of images) {
      if (!(await this.hasContent(path))) {
        throw new GenerationFailedException('ffmpeg did not produce an image', errorOutput)
      }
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
