import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'

import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import type ThumbnailProcessInterface from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'
import type { StartThumbnailProcess } from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'

const MAX_STDERR_LENGTH = 4_096
const KILLED_EXIT_CODE = 137

export default class FfmpegProcess implements ThumbnailProcessInterface {
  private readonly process: ChildProcess
  private readonly completion: Promise<number>
  private stderr = ''

  constructor(ffmpegPath: string, parameters: string[]) {
    // Without "detached", Ctrl+C in a terminal also stops ffmpeg, and the active videos would count as failed.
    this.process = spawn(ffmpegPath, parameters, { stdio: ['ignore', 'ignore', 'pipe'], detached: true })
    this.process.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-MAX_STDERR_LENGTH)
    })

    this.completion = new Promise((resolve, reject) => {
      this.process.once('error', reject)
      this.process.once('close', exitCode => {
        resolve(exitCode ?? KILLED_EXIT_CODE)
      })
    })
  }

  public kill() {
    this.process.kill('SIGKILL')
  }

  public async waitForCompletion() {
    return await this.completion
  }

  public getStderr() {
    return this.stderr
  }
}

const createParameters = (videoPath: string, outputPath: string) => [
  '-nostdin',
  '-loglevel',
  'error',
  '-y',
  '-i',
  `file:${videoPath}`,
  '-vf',
  'scale=640:-2,thumbnail',
  '-frames:v',
  '1',
  `file:${outputPath}`,
]

export const createFfmpegStarter =
  (ffmpegPath: string): StartThumbnailProcess =>
  (videoPath, outputPath) =>
    new FfmpegProcess(ffmpegPath, createParameters(videoPath, outputPath))

export const assertFfmpegAvailable = async (ffmpegPath: string) => {
  const exitCode = await new FfmpegProcess(ffmpegPath, ['-version']).waitForCompletion().catch(() => null)

  if (exitCode !== 0) {
    throw new ConfigurationException(`Cannot run ffmpeg at "${ffmpegPath}". Install it, or set FFMPEG_PATH`)
  }
}
