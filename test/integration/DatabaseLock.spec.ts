import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { expect, it } from 'vitest'

const run = promisify(execFile)

const PROCESS_COUNT = 6
const ROUND_COUNT = 300
const ROUND_MS = 15

const createDeadProcessId = async () => {
  const { stdout } = await run('/bin/sh', ['-c', 'echo $$'])

  return Number(stdout)
}

const createStaleLock = async (dataDir: string, processId: number) => {
  await mkdir(join(dataDir, 'lock'), { recursive: true })
  await writeFile(
    join(dataDir, 'lock', 'owner.json'),
    JSON.stringify({ token: 'crashed', host: hostname(), processId, startedAt: '2026-01-02T03:04:05.000Z' }),
  )
}

it('gives the lock to only one of several processes that start together, also after a crash', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'thumbs-lock-race-'))
  const deadProcessId = await createDeadProcessId()

  for (let round = 0; round < ROUND_COUNT; round += 2) await createStaleLock(join(folder, String(round)), deadProcessId)

  const script = `
    import { setTimeout as sleep } from 'node:timers/promises'
    import DatabaseLock from '#src/infrastructure/database/DatabaseLock'

    const startsAt = ${Date.now() + 2_000}
    const acquired = []

    for (let round = 0; round < ${ROUND_COUNT}; round++) {
      const roundStartsAt = startsAt + round * ${ROUND_MS}

      await sleep(Math.max(0, roundStartsAt - Date.now() - 2))
      while (Date.now() < roundStartsAt);

      await DatabaseLock.acquire(${JSON.stringify(folder)} + '/' + round).then(() => acquired.push(round), () => undefined)
    }

    await sleep(1_000)
    console.log(JSON.stringify(acquired))
  `

  const results = await Promise.all(
    Array.from({ length: PROCESS_COUNT }, () => run(process.execPath, ['--input-type=module', '--eval', script])),
  )
  const acquired = results.flatMap(({ stdout }) => JSON.parse(stdout) as number[]).sort((a, b) => a - b)

  await rm(folder, { recursive: true })
  expect(acquired).toEqual(Array.from({ length: ROUND_COUNT }, (_, round) => round))
})
