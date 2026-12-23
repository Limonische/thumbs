import { writeFile } from 'node:fs/promises'

import type ThumbnailProcessInterface from '#src/features/thumbnail/ThumbnailProcessInterface'
import type { StartThumbnailProcess, ThumbnailImage } from '#src/features/thumbnail/ThumbnailProcessInterface'

export default class FakeThumbnailProcess implements ThumbnailProcessInterface {
  public isKilled = false
  public ignoresKill = false

  private readonly completion = Promise.withResolvers<number>()
  private stderr = ''

  public writeError(text: string) {
    this.stderr += text
  }

  public exit(statusCode: number, stderr = '') {
    this.writeError(stderr)
    this.completion.resolve(statusCode)
  }

  public crash(error: Error) {
    this.completion.reject(error)
  }

  public kill() {
    this.isKilled = true

    if (!this.ignoresKill) this.exit(137)
  }

  public async waitForCompletion() {
    return await this.completion.promise
  }

  public getStderr() {
    return this.stderr
  }
}

export type ProcessBehaviour = (process: FakeThumbnailProcess, images: ThumbnailImage[], videoPath: string) => unknown

export const succeed: ProcessBehaviour = async (process, images) => {
  await Promise.all(images.map(({ width, path }) => writeFile(path, `image ${width}`)))
  process.exit(0)
}

export const failWith =
  (stderr: string): ProcessBehaviour =>
  process => {
    process.exit(1, stderr)
  }

export class FakeProcessStarter {
  public readonly processes: FakeThumbnailProcess[] = []
  public readonly videoPaths: string[] = []

  private readonly firstStart = Promise.withResolvers<FakeThumbnailProcess>()

  constructor(public behaviour: ProcessBehaviour = succeed) {}

  public readonly start: StartThumbnailProcess = (videoPath, images) => {
    const process = new FakeThumbnailProcess()

    this.processes.push(process)
    this.videoPaths.push(videoPath)
    this.behaviour(process, images, videoPath)
    this.firstStart.resolve(process)

    return process
  }

  public async waitForStart() {
    return await this.firstStart.promise
  }
}
