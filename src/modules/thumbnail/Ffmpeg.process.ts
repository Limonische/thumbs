import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'

import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import type ThumbnailProcessInterface from '#src/modules/thumbnail/interfaces/ThumbnailProcess.interface'

const MAX_OUTPUT_LENGTH = 4_096

export const KILLED_EXIT_CODE = 137

export type FfmpegPaths = {
  ffmpegPath: string
  ffprobePath: string
}

export default class FfmpegProcess implements ThumbnailProcessInterface {
  private readonly process: ChildProcess
  private readonly completion: Promise<number>
  private stdout = ''
  private stderr = ''

  constructor(executablePath: string, parameters: string[]) {
    // Without "detached", Ctrl+C in a terminal also stops ffmpeg, and the active videos would count as failed.
    this.process = spawn(executablePath, parameters, { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    this.process.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      this.stdout = (this.stdout + chunk).slice(-MAX_OUTPUT_LENGTH)
    })
    this.process.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-MAX_OUTPUT_LENGTH)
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

  public getStdout() {
    return this.stdout
  }

  public getStderr() {
    return this.stderr
  }
}

const assertExecutable = async (name: string, path: string, setting: string) => {
  const exitCode = await new FfmpegProcess(path, ['-version']).waitForCompletion().catch(() => null)

  if (exitCode !== 0) throw new ConfigurationException(`Cannot run ${name} at "${path}". Install it, or set ${setting}`)
}

export const assertFfmpegAvailable = async ({ ffmpegPath, ffprobePath }: FfmpegPaths) => {
  await assertExecutable('ffmpeg', ffmpegPath, 'FFMPEG_PATH')
  await assertExecutable('ffprobe', ffprobePath, 'FFPROBE_PATH')
}
