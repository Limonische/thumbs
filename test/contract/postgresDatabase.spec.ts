import { setTimeout as sleep } from 'node:timers/promises'

import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createDatabaseConnection } from '#src/infrastructure/database/createDatabaseConnection'
import { withDatabaseErrors } from '#src/infrastructure/database/toDatabaseError'
import VideoRepository from '#src/infrastructure/database/VideoRepository'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import { describeDatabase } from '#test/contract/describeDatabase'
import { startPostgres } from '#test/helpers/containers'
import { createTestDatabase } from '#test/helpers/createTestDatabase'

describe('Postgres', () => {
  let container: StartedPostgreSqlContainer

  beforeAll(async () => {
    container = await startPostgres()
  })

  afterAll(async () => {
    await container.stop()
  })

  describeDatabase('Postgres', () => createTestDatabase(container.getConnectionUri()))

  it('reports a dropped connection as an outage and recovers', async () => {
    const connection = await createTestDatabase(container.getConnectionUri())
    const blocker = await createDatabaseConnection({ databaseUrl: container.getConnectionUri() })
    const videos = new VideoRepository(connection.database)

    await blocker.database.transaction(async transaction => {
      await transaction.execute(sql`lock table videos in access exclusive mode`)

      const counting = expect(videos.countByStatus()).rejects.toThrow(UnavailableException)

      await expect
        .poll(async () => {
          const { rows } = (await transaction.execute(
            sql`select pg_terminate_backend(pid) from pg_stat_activity where wait_event_type = 'Lock'`,
          )) as { rows: unknown[] }

          return rows
        })
        .toHaveLength(1)
      await counting
    })

    expect(await videos.countByStatus()).toEqual({ pending: 0, done: 0, failed: 0 })
    await Promise.all([connection.close(), blocker.close()])
  })

  it('survives losing its connection between two queries of a transaction', async () => {
    const connection = await createTestDatabase(container.getConnectionUri())
    const other = await createDatabaseConnection({ databaseUrl: container.getConnectionUri() })

    const interruptedTransaction = withDatabaseErrors(() =>
      connection.database.transaction(async transaction => {
        const { rows } = (await transaction.execute(sql`select pg_backend_pid() as id`)) as { rows: { id: number }[] }

        await other.database.execute(sql`select pg_terminate_backend(${rows[0]?.id})`)
        await sleep(200)
        await transaction.execute(sql`select 1`)
      }),
    )

    await expect(interruptedTransaction).rejects.toThrow(UnavailableException)
    await expect(connection.ping()).resolves.toBeUndefined()
    await Promise.all([connection.close(), other.close()])
  })

  it('reports a query that is never answered as an outage, and closes all the same', async () => {
    const connection = await createDatabaseConnection({
      databaseUrl: container.getConnectionUri(),
      queryTimeoutMs: 200,
    })
    const query = withDatabaseErrors(() => connection.database.execute(sql`select pg_sleep(20)`))

    await expect(query).rejects.toThrow(UnavailableException)
    void connection.database.transaction(() => new Promise(() => undefined))
    await sleep(200)

    const startedAt = performance.now()

    await connection.close()
    expect(performance.now() - startedAt).toBeLessThan(5_000)
  })

  it('reports an unreachable server as an outage', async () => {
    const connection = await createDatabaseConnection({ databaseUrl: 'postgres://user:password@127.0.0.1:1/thumbs' })

    await expect(connection.ping()).rejects.toThrow(UnavailableException)
    await expect(connection.migrate()).rejects.toThrow(UnavailableException)
    await connection.close()
  })
})
