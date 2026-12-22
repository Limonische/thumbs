import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import VideoRepository from '#src/modules/catalog/Video.repository'
import { createDatabase } from '#src/modules/database/createDatabase'
import { startPostgres } from '#test/containers'
import { describeCatalog } from '#test/contract/describeCatalog'
import { createTestDatabase } from '#test/fakes/createTestDatabase'

describe('Postgres', () => {
  let container: StartedPostgreSqlContainer

  beforeAll(async () => {
    container = await startPostgres()
  })

  afterAll(async () => {
    await container.stop()
  })

  describeCatalog('Postgres', () => createTestDatabase(container.getConnectionUri()))

  it('reports a dropped connection as an outage and recovers', async () => {
    const connection = await createTestDatabase(container.getConnectionUri())
    const blocker = await createDatabase({ databaseUrl: container.getConnectionUri() })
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

  it('reports an unreachable server as an outage', async () => {
    const connection = await createDatabase({ databaseUrl: 'postgres://user:password@127.0.0.1:1/thumbs' })

    await expect(connection.ping()).rejects.toThrow(UnavailableException)
    await expect(connection.migrate()).rejects.toThrow(UnavailableException)
    await connection.close()
  })
})
