import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import DatabaseLock from '#src/infrastructure/database/DatabaseLock'
import DatabaseLockedException from '#src/infrastructure/database/DatabaseLockedException'

describe('DatabaseLock', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'thumbs-lock-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true })
  })

  const writeLock = async (content: string) => {
    await mkdir(join(dataDir, 'lock'))
    await writeFile(join(dataDir, 'lock', 'owner.json'), content)
  }

  const writeOwner = (owner: { host?: string; processId?: number }) =>
    writeLock(
      JSON.stringify({
        token: 'earlier',
        host: hostname(),
        processId: process.pid,
        startedAt: '2026-01-02T03:04:05.000Z',
        ...owner,
      }),
    )

  it('can be acquired again after it is released, and leaves nothing behind', async () => {
    await (await DatabaseLock.acquire(dataDir)).release()
    await (await DatabaseLock.acquire(dataDir)).release()

    expect(await readdir(dataDir)).toEqual([])
  })

  it('creates the data folder', async () => {
    await expect(DatabaseLock.acquire(join(dataDir, 'new', 'data'))).resolves.toBeInstanceOf(DatabaseLock)
  })

  it('is refused while its owner is alive, and taken over once it is gone', async () => {
    const owner = spawn('sleep', ['30'])

    await writeOwner({ processId: owner.pid })

    const acquiring = DatabaseLock.acquire(dataDir)

    await expect(acquiring).rejects.toThrow(DatabaseLockedException)
    await expect(acquiring).rejects.toThrow(`process ${String(owner.pid)}`)

    owner.kill()
    await once(owner, 'exit')
    await (await DatabaseLock.acquire(dataDir)).release()
    expect(await readdir(dataDir)).toEqual([])
  })

  it('is taken over when it belongs to an earlier process with the same ID', async () => {
    await writeOwner({})
    await expect(DatabaseLock.acquire(dataDir)).resolves.toBeInstanceOf(DatabaseLock)
  })

  it('is refused when it belongs to another host, whose processes cannot be seen', async () => {
    await writeOwner({ host: 'other-container' })

    const acquiring = DatabaseLock.acquire(dataDir)

    await expect(acquiring).rejects.toThrow(`process ${process.pid} on other-container`)
    await expect(acquiring).rejects.toThrow(`delete ${join(dataDir, 'lock')}`)
  })

  it.each(['', '{}', '123'])('is refused when its owner is unknown (%j)', async content => {
    await writeLock(content)
    await expect(DatabaseLock.acquire(dataDir)).rejects.toThrow(DatabaseLockedException)
  })

  it('is refused when its folder holds only an unrelated file', async () => {
    await mkdir(join(dataDir, 'lock'))
    await writeFile(join(dataDir, 'lock', '.DS_Store'), '')

    await expect(DatabaseLock.acquire(dataDir)).rejects.toThrow(DatabaseLockedException)
  })
})
