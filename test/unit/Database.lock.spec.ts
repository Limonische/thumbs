import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import DatabaseLock from '#src/modules/database/Database.lock'
import DatabaseLockedException from '#src/modules/database/exceptions/DatabaseLocked.exception'

describe('DatabaseLock', () => {
  let folder: string
  let lockPath: string

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-lock-'))
    lockPath = join(folder, 'data', 'lock')
  })

  afterEach(async () => {
    await rm(folder, { recursive: true })
  })

  it('can be acquired again after it is released', async () => {
    const lock = await DatabaseLock.acquire(join(folder, 'data'))

    expect(await readFile(lockPath, 'utf8')).toBe(String(process.pid))

    await lock.release()
    await (await DatabaseLock.acquire(join(folder, 'data'))).release()
  })

  it('is refused while its owner is alive, and taken over once it is gone', async () => {
    const owner = spawn('sleep', ['30'])

    await (await DatabaseLock.acquire(join(folder, 'data'))).release()
    await writeFile(lockPath, String(owner.pid))

    const acquiring = DatabaseLock.acquire(join(folder, 'data'))

    await expect(acquiring).rejects.toThrow(DatabaseLockedException)
    await expect(acquiring).rejects.toThrow(`process ${String(owner.pid)}`)

    owner.kill()
    await once(owner, 'exit')
    await (await DatabaseLock.acquire(join(folder, 'data'))).release()
  })

  it.each([
    ['has no process ID', ''],
    ['belongs to an earlier process with the same ID', String(process.pid)],
  ])('is taken over when it %s', async (_, content) => {
    await (await DatabaseLock.acquire(join(folder, 'data'))).release()
    await writeFile(lockPath, content)

    await expect(DatabaseLock.acquire(join(folder, 'data'))).resolves.toBeInstanceOf(DatabaseLock)
  })
})
