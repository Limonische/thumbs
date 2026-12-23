import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'

import ConfigurationException from '#src/shared/exceptions/ConfigurationException'

const MAX_OUTPUT_LENGTH = 4_096

export const KILLED_EXIT_CODE = 137

export type FfmpegPaths = {
  ffmpegPath: string
  ffprobePath: string
}

export default class FfmpegProcess {
  public readonly completion: Promise<number>
  public stdout = ''
  public stderr = ''

  private readonly process: ChildProcess

  constructor(executablePath: string, parameters: string[], timeoutMs?: number) {
    // Without "detached", Ctrl+C in a terminal also stops ffmpeg, and the active videos would count as failed.
    this.process = spawn(executablePath, parameters, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    })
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
}

const assertExecutable = async (name: string, path: string, setting: string) => {
  const exitCode = await new FfmpegProcess(path, ['-version']).completion.catch(() => null)

  if (exitCode !== 0) throw new ConfigurationException(`Cannot run ${name} at "${path}". Install it, or set ${setting}`)
}

export const assertFfmpegAvailable = async ({ ffmpegPath, ffprobePath }: FfmpegPaths) => {
  await assertExecutable('ffmpeg', ffmpegPath, 'FFMPEG_PATH')
  await assertExecutable('ffprobe', ffprobePath, 'FFPROBE_PATH')
}
