import { execFile } from 'node:child_process'
import { access, chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it as baseIt, vi } from 'vitest'

import AttemptResult from '#src/infrastructure/database/AttemptResult'
import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import { attempts } from '#src/infrastructure/database/schema'
import { createCorruptVideo, createVideo, getImageSize } from '#test/integration/createSamples'
import type { CliOptions } from '#test/integration/runCli'
import { FAKE_FFMPEG_PATH, runCli, startCli } from '#test/integration/runCli'

const POLL = { timeout: 30_000, interval: 50 }

const listFiles = async (folder: string) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort()

const inEveryWidth = (...paths: string[]) =>
  paths.flatMap(path => [320, 640, 1_280].map(width => `${path}.${width}.jpg`)).sort()

let samples: string

const createWorkspace = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'thumbs-run-'))
  const videos = join(folder, 'videos')
  const thumbnails = join(folder, 'thumbnails')
  const temporary = join(folder, 'temporary')
  const started: ReturnType<typeof startCli>[] = []

  await mkdir(temporary)
  await cp(samples, videos, { recursive: true, preserveTimestamps: true })

  return {
    folder,
    videos,
    thumbnails,
    temporary,
    run: (parameters: string[] = [videos], env: Record<string, string> = {}) =>
      runCli(['run', ...parameters], { cwd: folder, env: { TMPDIR: temporary, ...env } }),
    start: (parameters: string[], { env, ...options }: Omit<CliOptions, 'cwd'>) => {
      const cli = startCli(['run', ...parameters], { cwd: folder, env: { TMPDIR: temporary, ...env }, ...options })

      started.push(cli)

      return cli
    },
    remove: async () => {
      for (const { process, completion } of started) {
        process.kill('SIGKILL')
        await completion
      }

      await rm(folder, { recursive: true })
    },
    createSlowVideos: async (count: number) => {
      await rm(videos, { recursive: true })
      await mkdir(videos)

      for (let index = 0; index < count; index++) await writeFile(join(videos, `${index}.mp4`), 'video')
    },
    listAttempts: async () => {
      const connection = await createDatabaseConnection({ dataDir: join(folder, '.thumbs', 'database') })
      const records = await connection.database.select().from(attempts)

      await connection.close()

      return records.map(({ result }) => result)
    },
    waitForThumbnail: async () => {
      await vi.waitFor(async () => {
        expect(await readdir(thumbnails)).not.toEqual([])
      }, POLL)
    },
  }
}

type Workspace = Awaited<ReturnType<typeof createWorkspace>>

const it = baseIt.extend<{ workspace: Workspace }>({
  // Vitest requires the first parameter to be destructured, even when it is empty.
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = await createWorkspace()

    await use(workspace)
    await workspace.remove()
  },
})

describe.concurrent('thumbs run', () => {
  beforeAll(async () => {
    samples = await mkdtemp(join(tmpdir(), 'thumbs-samples-'))
    await mkdir(join(samples, 'trips'))
    await Promise.all([
      createVideo(join(samples, 'a.mp4')),
      createVideo(join(samples, 'UPPER.MP4')),
      createVideo(join(samples, 'trips', 'b.mov')),
    ])
  })

  afterAll(async () => {
    await rm(samples, { recursive: true })
  })

  it('creates thumbnails in every width in mirrored folders and reports failures', async ({
    workspace: { videos, thumbnails, temporary, run },
  }) => {
    await createCorruptVideo(join(videos, 'corrupt.mp4'))

    const { exitCode, stdout } = await run()

    expect(stdout).toContain('Found 4 videos: 3 generated, 1 failed, 0 unchanged')
    expect(exitCode).toBe(1)
    expect(await listFiles(thumbnails)).toEqual(inEveryWidth('UPPER.MP4', 'a.mp4', 'trips/b.mov'))
    expect(await readdir(temporary)).toEqual([])

    for (const width of [320, 640, 1_280]) {
      expect(await getImageSize(join(thumbnails, `a.mp4.${width}.jpg`))).toMatchObject({ width })
    }
  })

  it('adds a new width to finished videos on the next run', async ({ workspace: { videos, thumbnails, run } }) => {
    const env = { FFMPEG_PATH: FAKE_FFMPEG_PATH }

    expect((await run([videos, '--widths', '320'], env)).stdout).toContain('3 generated')
    expect(await listFiles(thumbnails)).toEqual(['UPPER.MP4.320.jpg', 'a.mp4.320.jpg', 'trips/b.mov.320.jpg'])

    expect((await run([videos], { ...env, THUMBNAIL_WIDTHS: '320,640' })).stdout).toContain('3 generated')
    expect(await listFiles(thumbnails)).toHaveLength(6)

    expect((await run([videos, '--widths', '640'], env)).stdout).toContain('0 generated, 0 failed, 3 unchanged')
    expect(await listFiles(thumbnails)).toHaveLength(6)
  })

  it('does nothing on a second run, then processes a video that changed', async ({
    workspace: { folder, videos, run },
  }) => {
    const env = { FFMPEG_PATH: FAKE_FFMPEG_PATH, FAKE_FFMPEG_LOG: join(folder, 'ffmpeg.log') }

    await run([videos], env)
    await rm(env.FAKE_FFMPEG_LOG)

    expect(await run([videos], env)).toMatchObject({ exitCode: 0 })
    await expect(access(env.FAKE_FFMPEG_LOG)).rejects.toThrow()

    await utimes(join(videos, 'a.mp4'), 1, 1)

    const { stdout } = await run([videos], env)

    expect(stdout).toContain('Found 3 videos: 1 generated, 0 failed, 2 unchanged')
    expect((await readFile(env.FAKE_FFMPEG_LOG, 'utf8')).trim().split('\n')).toHaveLength(1)
  })

  it('mentions earlier failures without failing again', async ({ workspace: { videos, run } }) => {
    await createCorruptVideo(join(videos, 'corrupt.mp4'))
    await run()

    const { exitCode, stdout } = await run()

    expect(exitCode).toBe(0)
    expect(stdout).toContain('1 video failed earlier')
  })

  it('restores deleted thumbnails when asked to verify', async ({ workspace: { videos, thumbnails, run } }) => {
    await run()
    await rm(join(thumbnails, 'a.mp4.640.jpg'))

    expect((await run()).stdout).toContain('0 generated')
    expect((await run([videos, '--verify'])).stdout).toContain('1 generated')
    await expect(access(join(thumbnails, 'a.mp4.640.jpg'))).resolves.toBeUndefined()
  })

  it('reads settings from a .env file', async ({ workspace: { folder, thumbnails, run } }) => {
    await writeFile(join(folder, '.env'), 'SOURCE_DIR=videos\nTHUMBNAIL_WIDTHS=64\n')

    expect(await run([])).toMatchObject({ exitCode: 0 })
    expect(await listFiles(thumbnails)).toEqual(['UPPER.MP4.64.jpg', 'a.mp4.64.jpg', 'trips/b.mov.64.jpg'])
  })

  it('processes the rest and exits with 1 when a folder cannot be read', async ({ workspace: { videos, run } }) => {
    await chmod(join(videos, 'trips'), 0o000)

    const { exitCode, stdout } = await run()

    await chmod(join(videos, 'trips'), 0o755)
    expect(exitCode).toBe(1)
    expect(stdout).toContain('Found 2 videos: 2 generated, 0 failed, 0 unchanged')
  })

  it('does not scan its own output', async ({ workspace: { videos, run } }) => {
    await run([videos, '--output', join(videos, 'previews')])
    await cp(join(videos, 'a.mp4'), join(videos, 'previews', 'copy.mp4'))

    expect((await run([videos, '--output', join(videos, 'previews')])).stdout).toContain('Found 3 videos')
  })

  it.for<[string, (workspace: Workspace) => string[], Record<string, string>, string]>([
    ['the source folder is missing', ({ folder }) => [join(folder, 'missing')], {}, 'Cannot read the source folder'],
    ['no source folder is given', () => [], {}, 'SOURCE_DIR'],
    ['the data folder cannot be used', ({ videos }) => [videos, '--data', join(videos, 'a.mp4')], {}, 'Set DATA_DIR'],
    ['ffmpeg is missing', ({ videos }) => [videos], { FFMPEG_PATH: '/missing/ffmpeg' }, 'Cannot run ffmpeg'],
    ['a setting is invalid', ({ videos }) => [videos], { CONCURRENCY: '0' }, 'CONCURRENCY'],
  ])('exits with 2 and a one-line message when %s', async ([, createParameters, env, message], { workspace }) => {
    const { exitCode, stderr } = await workspace.run(createParameters(workspace), env)

    expect(exitCode).toBe(2)
    expect(stderr).toContain(message)
    expect(stderr.trim().split('\n')).toHaveLength(1)
  })

  it('does not remember a source folder that could not be read', async ({ workspace: { folder, run } }) => {
    expect(await run([join(folder, 'vidoes')])).toMatchObject({ exitCode: 2 })
    expect(await run()).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('3 generated') as string })
  })

  it('waits for the temporary folder instead of failing every video', async ({
    workspace: { folder, videos, run },
  }) => {
    const { exitCode, stderr } = await run([videos], {
      TMPDIR: join(folder, 'missing'),
      MAX_OUTAGE_SECONDS: '1',
      LOG_LEVEL: 'silent',
    })

    expect(exitCode).toBe(2)
    expect(stderr).toContain('temporary folder')
    expect((await run()).stdout).toContain('3 generated, 0 failed, 0 unchanged')
  })

  it('refuses another source folder unless it was moved', async ({ workspace: { folder, videos, run } }) => {
    const moved = join(folder, 'moved')

    await run()
    await cp(videos, moved, { recursive: true, preserveTimestamps: true })

    expect(await run([moved])).toMatchObject({ exitCode: 2, stderr: expect.stringContaining('--relocate') as string })
    expect((await run([moved, '--relocate'])).stdout).toContain('0 generated, 0 failed, 3 unchanged')
  })

  it('finishes active videos after Ctrl+C in a terminal and the rest on the next run', async ({
    workspace: { folder, videos, thumbnails, run, start, createSlowVideos, listAttempts },
    expect,
  }) => {
    const ffmpegLog = join(folder, 'ffmpeg.log')
    const env = { FFMPEG_PATH: FAKE_FFMPEG_PATH, FAKE_FFMPEG_SECONDS: '0.5', CONCURRENCY: '1' }

    await createSlowVideos(4)

    const { completion, pressCtrlC } = start([videos], {
      env: { ...env, FAKE_FFMPEG_LOG: ffmpegLog },
      detached: true,
    })

    await vi.waitFor(() => access(ffmpegLog), POLL)
    pressCtrlC()

    expect((await completion).exitCode).toBe(130)
    expect(new Set(await listAttempts())).toEqual(new Set([AttemptResult.SUCCEEDED]))

    const { stdout, exitCode } = await run([videos], { ...env, FAKE_FFMPEG_SECONDS: '0' })

    expect(exitCode).toBe(0)
    expect(stdout).toMatch(/Found 4 videos: [123] generated, 0 failed/)
    expect(await listFiles(thumbnails)).toEqual(inEveryWidth('0.mp4', '1.mp4', '2.mp4', '3.mp4'))
  })

  it('can be started again straight after being killed', async ({
    workspace: { videos, thumbnails, run, start, createSlowVideos, waitForThumbnail },
    expect,
  }) => {
    const env = { FFMPEG_PATH: FAKE_FFMPEG_PATH, FAKE_FFMPEG_SECONDS: '0.5', CONCURRENCY: '1' }

    await createSlowVideos(3)

    const { process, completion } = start([videos], { env })

    await waitForThumbnail()
    process.kill('SIGKILL')
    await completion

    expect(await run([videos], { ...env, FAKE_FFMPEG_SECONDS: '0' })).toMatchObject({ exitCode: 0 })
    expect(await listFiles(thumbnails)).toEqual(expect.arrayContaining(inEveryWidth('0.mp4', '1.mp4', '2.mp4')))
  })

  it('refuses to share its embedded database with a second run', async ({
    workspace: { videos, run, start, waitForThumbnail },
    expect,
  }) => {
    const env = { FFMPEG_PATH: FAKE_FFMPEG_PATH }
    const { process, completion } = start([videos, '--watch', '--settle', '0'], { env })

    await waitForThumbnail()

    expect(await run([videos], env)).toMatchObject({
      exitCode: 2,
      stderr: expect.stringContaining('DATABASE_URL') as string,
    })

    process.kill('SIGINT')
    await completion
  })

  it('picks up videos added while watching, and stops cleanly', async ({
    workspace: { videos, thumbnails, start },
    expect,
  }) => {
    const { process, completion } = start([videos, '--watch', '--interval', '0.2', '--settle', '0'], {
      env: { FFMPEG_PATH: FAKE_FFMPEG_PATH },
    })

    await expect.poll(() => listFiles(thumbnails).catch(() => []), POLL).toHaveLength(9)
    await writeFile(join(videos, 'late.mp4'), 'video')
    await expect.poll(() => listFiles(thumbnails), POLL).toContain('late.mp4.1280.jpg')

    process.kill('SIGTERM')
    expect((await completion).exitCode).toBe(0)
  })

  it('exits with 2 when watching a missing folder', async ({ workspace: { folder, run } }) => {
    expect(await run([join(folder, 'missing'), '--watch'])).toMatchObject({ exitCode: 2 })
  })

  it('shows failures and retries them on request', async ({ workspace: { folder, videos, run } }) => {
    await createCorruptVideo(join(videos, 'corrupt.mp4'))
    await run()

    const status = await runCli(['status'], { cwd: folder })

    expect(status).toMatchObject({ exitCode: 0, stderr: '' })
    expect(status.stdout).toMatch(/^3 done {3}0 pending {3}1 failed\n {2}corrupt\.mp4 {2}.+ {3}1 attempt\n$/)

    expect((await runCli(['retry-failed'], { cwd: folder })).stdout).toContain('1 video will be tried again')
    expect((await runCli(['status'], { cwd: folder })).stdout).toContain('3 done   1 pending   0 failed')

    const { stdout, exitCode } = await run([videos], { FFMPEG_PATH: FAKE_FFMPEG_PATH })

    expect(stdout).toContain('1 generated, 0 failed, 3 unchanged')
    expect(exitCode).toBe(0)
  })

  it('removes thumbnails of deleted videos only after a week and on request', async ({
    workspace: { folder, videos, thumbnails, run },
  }) => {
    const prune = (...parameters: string[]) => runCli(['prune', videos, ...parameters], { cwd: folder })

    await run()
    await rm(join(videos, 'a.mp4'))
    await run()
    expect((await prune()).stdout).toBe('Nothing to remove\n')

    const connection = await createDatabaseConnection({ dataDir: join(folder, '.thumbs', 'database') })

    await connection.database.execute(
      sql`update videos set "missingSince" = now() - interval '8 days' where path = 'a.mp4'`,
    )
    await connection.close()

    expect(await prune()).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('  a.mp4\n') as string })
    expect(await listFiles(thumbnails)).toEqual(inEveryWidth('UPPER.MP4', 'a.mp4', 'trips/b.mov'))
    expect(await runCli(['prune', folder, '--apply'], { cwd: folder })).toMatchObject({ exitCode: 2 })

    expect(await prune('--apply')).toMatchObject({ exitCode: 0, stdout: 'Removed the thumbnails of 1 video\n' })
    expect(await listFiles(thumbnails)).toEqual(inEveryWidth('UPPER.MP4', 'trips/b.mov'))
  })

  it('keeps thumbnails that an earlier run stored in another folder', async ({
    workspace: { folder, videos, run },
  }) => {
    const other = join(folder, 'other')
    const prune = (...parameters: string[]) => runCli(['prune', videos, ...parameters], { cwd: folder })

    await run([videos, '--output', other])
    await rm(join(videos, 'a.mp4'))
    await run([videos, '--output', other])

    const connection = await createDatabaseConnection({ dataDir: join(folder, '.thumbs', 'database') })

    await connection.database.execute(
      sql`update videos set "missingSince" = now() - interval '8 days' where path = 'a.mp4'`,
    )
    await connection.close()

    expect(await prune('--apply')).toMatchObject({
      exitCode: 1,
      stdout: 'Removed the thumbnails of 0 videos\n',
      stderr: `Kept the thumbnails of 1 video in ${other}. Run the command again with that storage to remove them\n`,
    })
    expect(await listFiles(other)).toEqual(inEveryWidth('UPPER.MP4', 'a.mp4', 'trips/b.mov'))

    expect(await prune('--apply', '--output', other)).toMatchObject({
      exitCode: 0,
      stdout: 'Removed the thumbnails of 1 video\n',
    })
    expect(await listFiles(other)).toEqual(inEveryWidth('UPPER.MP4', 'trips/b.mov'))
  })

  it('does not create a database just to show its status', async ({ workspace: { folder } }) => {
    expect(await runCli(['status'], { cwd: folder })).toMatchObject({
      exitCode: 2,
      stderr: expect.stringContaining('DATA_DIR') as string,
    })
    expect((await readdir(folder)).sort()).toEqual(['temporary', 'videos'])
  })

  it('gives up after a long outage and finishes the videos on the next run', async ({
    workspace: { thumbnails, videos, run },
  }) => {
    await writeFile(thumbnails, 'not a folder')

    const { exitCode, stderr } = await run([videos], { MAX_OUTAGE_SECONDS: '1', LOG_LEVEL: 'silent' })

    expect(exitCode).toBe(2)
    expect(stderr).toMatch(/^Cannot write to the output folder \S+: (EEXIST|ENOTDIR): .+\n$/)

    await rm(thumbnails)
    expect((await run()).stdout).toContain('3 generated, 0 failed, 0 unchanged')
  })

  it('ends quietly when the reader of its output stops early', async ({ workspace: { folder, run } }) => {
    await run()

    const { process, completion } = startCli(['status'], { cwd: folder })

    process.stdout.destroy()

    expect(await completion).toMatchObject({ exitCode: 0, stderr: '' })
  })

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])('exits with 130 when %s interrupts a task', async signalName => {
    const script = `
      import { executeCommand } from '#src/commands/utils/executeCommand'

      await executeCommand(async ({ signal }) => {
        process.kill(process.pid, '${signalName}')
        await new Promise(resolve => setTimeout(resolve, 200))
        signal.throwIfAborted()
      })
    `

    await expect(
      promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script]),
    ).rejects.toMatchObject({
      code: 130,
      stderr: '',
    })
  })

  it('ends even when a file system call is frozen', async ({ workspace: { folder } }) => {
    const pipe = join(folder, 'pipe')

    await promisify(execFile)('mkfifo', [pipe])

    const script = `
      import { open } from 'node:fs/promises'
      import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
      import { executeCommand } from '#src/commands/utils/executeCommand'

      await executeCommand(async context => {
        const stuck = new StuckOperationsTracker(1)

        context.watchStuckOperations(stuck)
        void stuck.runWithin(30_000, 'pipe', () => open(${JSON.stringify(pipe)}, 'r')).catch(() => undefined)

        return 2
      })
    `
    const running = promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script], {
      timeout: 10_000,
    })

    await expect(running).rejects.toMatchObject({
      signal: 'SIGKILL',
      killed: false,
      stderr: expect.stringContaining('frozen') as string,
    })
  })
})
