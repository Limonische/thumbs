import type { AddressInfo } from 'node:net'
import { createServer } from 'node:net'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import AttemptResult from '#src/infrastructure/database/AttemptResult'
import MetricsObserver from '#src/infrastructure/metrics/MetricsObserver'
import type { HealthChecks } from '#src/infrastructure/metrics/MetricsServer'
import MetricsServer from '#src/infrastructure/metrics/MetricsServer'
import ConfigurationException from '#src/shared/exceptions/ConfigurationException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'

const isHealthy = () => Promise.resolve()

describe('MetricsServer', () => {
  let stuck: StuckOperationsTracker
  let observer: MetricsObserver
  let checks: HealthChecks
  let server: MetricsServer
  let url: string
  let countWaiting: () => Promise<number>

  beforeEach(async () => {
    stuck = new StuckOperationsTracker(1)
    countWaiting = () => Promise.resolve(7)
    observer = new MetricsObserver({ stuck, countWaiting: () => countWaiting(), deadlineMs: 50 })
    checks = { redis: isHealthy, database: isHealthy, stuck: () => stuck.assertAvailable() }
    server = new MetricsServer(observer, checks, { deadlineMs: 50 })
    url = `http://127.0.0.1:${await server.start(0)}`
  })

  afterEach(async () => {
    await server.stop()
  })

  const get = async (path: string) => {
    const response = await fetch(`${url}${path}`)

    return { status: response.status, body: await response.text(), type: response.headers.get('content-type') }
  }

  it('is ready when every check passes', async () => {
    expect(await get('/health/ready')).toMatchObject({ status: 200, body: '{"status":"ready","problems":{}}' })
  })

  it('is alive but not ready when a check fails, and names the cause', async () => {
    checks.database = () => Promise.reject(new UnavailableException('The database is unavailable'))

    const { status, body } = await get('/health/ready')

    expect(status).toBe(503)
    expect(JSON.parse(body)).toEqual({ status: 'not ready', problems: { database: 'The database is unavailable' } })
    expect(await get('/health/live')).toMatchObject({ status: 200 })
  })

  it('is not ready when a check does not finish in time', async () => {
    checks.redis = () => new Promise(() => undefined)

    const { status, body } = await get('/health/ready')

    expect(status).toBe(503)
    expect(JSON.parse(body)).toMatchObject({ problems: { redis: 'No answer within 0.05 seconds' } })
  })

  it('is not ready at the stuck limit', async () => {
    stuck.track(new Promise(() => undefined))

    expect(await get('/health/ready')).toMatchObject({
      status: 503,
      body: expect.stringContaining('1 operations are stuck') as string,
    })
  })

  it('shows metrics for finished, active, waiting and stuck work', async () => {
    observer.jobStarted()
    observer.jobStarted()
    observer.jobFinished(AttemptResult.SUCCEEDED, { durationMs: 1_500, isFinal: true })
    stuck.track(new Promise(() => undefined))

    const { status, body, type } = await get('/metrics')

    expect(status).toBe(200)
    expect(type).toContain('text/plain')
    expect(body).toContain('thumbnails_processed_total{result="succeeded"} 1')
    expect(body).toContain('thumbnails_processed_total{result="failed"} 0')
    expect(body).toContain('thumbnails_duration_seconds_sum 1.5')
    expect(body).toMatch(/^thumbnails_active 1$/m)
    expect(body).toMatch(/^thumbnails_waiting 7$/m)
    expect(body).toMatch(/^thumbnails_stuck 1$/m)
  })

  it.each<[string, () => Promise<number>]>([
    ['fails', () => Promise.reject(new UnavailableException('no Redis'))],
    ['hangs', () => new Promise(() => undefined)],
  ])('still shows the other metrics when counting waiting jobs %s', async (_, count) => {
    countWaiting = count

    const { status, body } = await get('/metrics')

    expect(status).toBe(200)
    expect(body).toMatch(/^thumbnails_waiting Nan$/im)
    expect(body).toMatch(/^thumbnails_active 0$/m)
  })

  it('answers unknown paths with 404', async () => {
    expect(await get('/missing')).toMatchObject({ status: 404 })
  })

  it('explains that its port is in use', async () => {
    const other = createServer()

    await new Promise<void>(resolve => other.listen(0, resolve))

    const starting = new MetricsServer(observer, checks).start((other.address() as AddressInfo).port)

    await expect(starting).rejects.toThrow(ConfigurationException)
    await expect(starting).rejects.toThrow('METRICS_PORT')
    other.close()
  })
})
