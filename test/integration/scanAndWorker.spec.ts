import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import type { StartedRedisContainer } from '@testcontainers/redis'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it as baseIt } from 'vitest'

import AttemptResult from '#src/infrastructure/database/AttemptResult'
import type { DatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import { attempts, videos } from '#src/infrastructure/database/schema'
import { startPostgres, startRedis } from '#test/helpers/containers'
import { createProxy } from '#test/integration/createProxy'
import { FAKE_FFMPEG_PATH, runCli, startCli } from '#test/integration/runCli'

const POLL = { timeout: 30_000, interval: 50 }

let postgres: StartedPostgreSqlContainer
let redis: StartedRedisContainer
let admin: DatabaseConnection
let workspaceCount = 0

const createWorkspace = async () => {
  const number = ++workspaceCount
  const folder = await mkdtemp(join(tmpdir(), 'thumbs-worker-'))
  const databaseUrl = new URL(postgres.getConnectionUri())
  const sourceDir = join(folder, 'videos')
  const temporaryDir = join(folder, 'tmp')

  databaseUrl.pathname = `/workspace_${number}`
  await admin.database.execute(sql.raw(`create database workspace_${number}`))
  await Promise.all([mkdir(sourceDir), mkdir(temporaryDir)])

  const environment = {
    SOURCE_DIR: sourceDir,
    TMPDIR: temporaryDir,
    DATABASE_URL: databaseUrl.href,
    REDIS_URL: `${redis.getConnectionUrl()}/${number}`,
    FFMPEG_PATH: FAKE_FFMPEG_PATH,
    JOB_LOCK_SECONDS: '2',
    METRICS_PORT: '0',
    THUMBNAIL_WIDTHS: '640',
  }
  const connection = await createDatabaseConnection({ databaseUrl: databaseUrl.href })
  const workers: ReturnType<typeof startCli>[] = []

  const run = (command: string, env: Record<string, string> = {}) =>
    runCli([command], { cwd: folder, env: { ...environment, ...env } })

  return {
    folder,
    run,
    getDatabaseUrl: (proxyUrl: string) => databaseUrl.href.replace(databaseUrl.host, new URL(proxyUrl).host),
    addVideos: async (...names: string[]) => {
      await Promise.all(names.map(name => writeFile(join(sourceDir, name), 'video')))
    },
    scan: async (env?: Record<string, string>) => {
      expect(await run('migrate')).toMatchObject({ exitCode: 0 })

      return run('scan', env)
    },
    startWorker: (env: Record<string, string> = {}) => {
      const worker = startCli(['worker'], { cwd: folder, env: { ...environment, ...env } })

      workers.push(worker)

      return worker
    },
    listThumbnails: async () => (await readdir(join(folder, 'thumbnails')).catch(() => [])).sort(),
    listAttempts: async () =>
      (await connection.database.select().from(attempts).orderBy(attempts.id)).map(({ result }) => result),
    getStatuses: async () =>
      Object.fromEntries((await connection.database.select().from(videos)).map(({ path, status }) => [path, status])),
    getLastError: async () => (await connection.database.select().from(videos))[0]?.lastError,
    close: async () => {
      for (const { process } of workers) process.kill('SIGKILL')

      await Promise.all(workers.map(({ completion }) => completion))
      await connection.close()
      await rm(folder, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

type Workspace = Awaited<ReturnType<typeof createWorkspace>>

const provideWorkspace = async (use: (workspace: Workspace) => Promise<void>) => {
  const workspace = await createWorkspace()

  await use(workspace)
  await workspace.close()
}

// Vitest requires the first parameter to be destructured, even when it is empty.
/* eslint-disable no-empty-pattern */
const it = baseIt.extend<{ workspace: Workspace; otherWorkspace: Workspace }>({
  workspace: ({}, use) => provideWorkspace(use),
  otherWorkspace: ({}, use) => provideWorkspace(use),
})
/* eslint-enable no-empty-pattern */

describe.concurrent('thumbs scan and worker', () => {
  beforeAll(async () => {
    ;[postgres, redis] = await Promise.all([startPostgres(), startRedis()])
    admin = await createDatabaseConnection({ databaseUrl: postgres.getConnectionUri() })
  })

  afterAll(async () => {
    await admin.close()
    await Promise.all([postgres.stop(), redis.stop()])
  })

  it('queues videos once, creates the widths chosen by the scan and stops cleanly', async ({ workspace, expect }) => {
    await workspace.addVideos('a.mp4', 'b.mp4')

    expect((await workspace.scan()).stdout).toContain('Found 2 videos: 2 queued, 0 unchanged')

    const { process, output, completion } = workspace.startWorker({ THUMBNAIL_WIDTHS: '320' })

    await expect.poll(workspace.getStatuses, POLL).toEqual({ 'a.mp4': 'done', 'b.mp4': 'done' })

    const port = /"metricsPort":(\d+)/.exec(output.stderr)?.[1]
    const [health, metrics] = await Promise.all(
      ['health/ready', 'metrics'].map(async path => (await fetch(`http://127.0.0.1:${port}/${path}`)).text()),
    )

    expect(health).toContain('"status":"ready"')
    expect(metrics).toContain('thumbnails_processed_total{result="succeeded"} 2')
    expect(await workspace.listThumbnails()).toEqual(['a.mp4.640.jpg', 'b.mp4.640.jpg'])
    expect((await workspace.run('scan')).stdout).toContain('Found 2 videos: 0 queued, 2 unchanged')

    process.kill('SIGTERM')
    expect((await completion).exitCode).toBe(0)
  })

  it('finishes a video whose worker was killed', async ({ workspace, expect }) => {
    await workspace.addVideos('a.mp4')
    await workspace.scan()

    const { process } = workspace.startWorker({ FAKE_FFMPEG_SECONDS: '5' })

    await expect.poll(workspace.listAttempts, POLL).toEqual([null])
    process.kill('SIGKILL')
    workspace.startWorker()

    await expect.poll(workspace.getStatuses, POLL).toEqual({ 'a.mp4': 'done' })
    expect(await workspace.listAttempts()).toEqual([null, AttemptResult.SUCCEEDED])
  })

  it('gives up on a video that keeps killing its worker, but not on the videos beside it', async ({ workspace }) => {
    let crashCount = 0
    let isFinished = false

    await workspace.addVideos('kills-worker.mp4', 'a.mp4', 'b.mp4', 'c.mp4')
    await workspace.scan()

    const keepWorkerRunning = async () => {
      for (;;) {
        const worker = workspace.startWorker({ CONCURRENCY: '4', FAKE_FFMPEG_SECONDS: '0.3' })
        const { signal } = await worker.completion

        if (signal !== 'SIGKILL' || isFinished) return

        crashCount++
      }
    }

    void keepWorkerRunning()

    try {
      await expect
        .poll(workspace.getStatuses, { ...POLL, timeout: 50_000 })
        .toEqual({ 'kills-worker.mp4': 'failed', 'a.mp4': 'done', 'b.mp4': 'done', 'c.mp4': 'done' })
      expect(crashCount).toBe(3)
    } finally {
      isFinished = true
    }
  })

  it('hands over a video when it is stopped before the video is finished', async ({ workspace, expect }) => {
    await workspace.addVideos('a.mp4')
    await workspace.scan()

    const { process, completion } = workspace.startWorker({
      FAKE_FFMPEG_SECONDS: '5',
      SHUTDOWN_SECONDS: '0.2',
      JOB_LOCK_SECONDS: '600',
    })

    await expect.poll(workspace.listAttempts, POLL).toEqual([null])
    process.kill('SIGTERM')

    expect((await completion).exitCode).toBe(0)
    expect(await workspace.listAttempts()).toEqual([AttemptResult.INTERRUPTED])
    expect(await workspace.getStatuses()).toEqual({ 'a.mp4': 'pending' })

    workspace.startWorker()

    await expect.poll(workspace.getStatuses, POLL).toEqual({ 'a.mp4': 'done' })
    expect(await workspace.listAttempts()).toEqual([AttemptResult.INTERRUPTED, AttemptResult.SUCCEEDED])
  })

  it('waits for the first scan instead of choosing the source folder itself', async ({ workspace, expect }) => {
    await workspace.addVideos('a.mp4')
    await workspace.run('migrate')

    const misconfigured = workspace.startWorker({ SOURCE_DIR: workspace.folder })
    const worker = workspace.startWorker()

    for (const { output } of [misconfigured, worker]) {
      await expect.poll(() => output.stderr, POLL).toContain('Waiting for the first scan')
    }

    expect(await workspace.scan()).toMatchObject({ exitCode: 0 })
    await expect.poll(workspace.getStatuses, POLL).toEqual({ 'a.mp4': 'done' })
    expect(await misconfigured.completion).toMatchObject({ exitCode: 2 })
  })

  it('keeps waiting for the first scan while the database is down', async ({ workspace, expect }) => {
    const proxy = await createProxy(postgres.getHost(), postgres.getPort())

    await workspace.addVideos('a.mp4')
    await workspace.run('migrate')

    const worker = workspace.startWorker({ DATABASE_URL: workspace.getDatabaseUrl(proxy.url) })

    await expect.poll(() => worker.output.stderr, POLL).toContain('Waiting for the first scan')
    proxy.interrupt()
    await expect.poll(() => worker.output.stderr, POLL).toContain('Waiting for an outage to end')
    proxy.restore()

    expect(await workspace.scan()).toMatchObject({ exitCode: 0 })
    await expect.poll(workspace.getStatuses, POLL).toEqual({ 'a.mp4': 'done' })
    worker.process.kill()
    expect(await worker.completion).toMatchObject({ exitCode: 0 })
    proxy.close()
  })

  it('leaves the jobs of another library on the same Redis alone', async ({ workspace, otherWorkspace, expect }) => {
    const env = { REDIS_URL: redis.getConnectionUrl() }

    await Promise.all([workspace.addVideos('a.mp4', 'b.mp4', 'c.mp4'), otherWorkspace.addVideos('d.mp4')])
    await workspace.scan(env)
    await otherWorkspace.scan(env)
    otherWorkspace.startWorker(env)

    await expect.poll(otherWorkspace.getStatuses, POLL).toEqual({ 'd.mp4': 'done' })
    workspace.startWorker(env)
    await expect.poll(workspace.getStatuses, POLL).toEqual({ 'a.mp4': 'done', 'b.mp4': 'done', 'c.mp4': 'done' })
    expect(await workspace.listAttempts()).toHaveLength(3)
  })

  it.for<[string, string, Record<string, string>, string]>([
    ['Redis is unreachable', 'worker', { REDIS_URL: 'redis://127.0.0.1:1' }, '127.0.0.1:1'],
    ['Postgres is unreachable', 'scan', { DATABASE_URL: 'postgres://127.0.0.1:1/thumbs' }, 'database'],
    ['no Redis is configured', 'scan', { REDIS_URL: '' }, 'REDIS_URL'],
    ['no database is configured', 'migrate', { DATABASE_URL: '' }, 'DATABASE_URL'],
    ['the database has no tables', 'worker', {}, 'thumbs migrate'],
  ])('exits with 2 and a one-line message when %s', async ([, command, env, message], { workspace }) => {
    const { exitCode, stderr } = await workspace.run(command, { LOG_LEVEL: 'silent', ...env })

    expect(exitCode).toBe(2)
    expect(stderr).toContain(message)
    expect(stderr.trim().split('\n')).toHaveLength(1)
  })
})
