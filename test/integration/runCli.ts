import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const CLI_PATH = fileURLToPath(new URL('../../dist/cli.js', import.meta.url))

export const FAKE_FFMPEG_PATH = fileURLToPath(new URL('./fake-ffmpeg.sh', import.meta.url))

export type CliOptions = {
  cwd: string
  env?: Record<string, string>
  detached?: boolean
}

export const startCli = (parameters: string[], { cwd, env, detached }: CliOptions) => {
  const process = spawn(globalThis.process.execPath, [CLI_PATH, ...parameters], {
    cwd,
    env: { PATH: globalThis.process.env.PATH, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  })
  const output = { stdout: '', stderr: '' }

  process.stdout.setEncoding('utf8').on('data', (chunk: string) => (output.stdout += chunk))
  process.stderr.setEncoding('utf8').on('data', (chunk: string) => (output.stderr += chunk))

  const completion = once(process, 'close').then(([exitCode, signal]) => ({
    exitCode: exitCode as number | null,
    signal: signal as NodeJS.Signals | null,
    ...output,
  }))

  const pressCtrlC = () => {
    if (process.pid) globalThis.process.kill(-process.pid, 'SIGINT')
  }

  return { process, output, completion, pressCtrlC }
}

export const runCli = async (parameters: string[], options: CliOptions) =>
  await startCli(parameters, options).completion
