import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import { hasErrorCode } from '#src/common/utils/hasErrorCode'
import { toError } from '#src/common/utils/toError'
import { withDeadline } from '#src/common/utils/withDeadline'
import type MetricsObserver from '#src/modules/metrics/Metrics.observer'

export const CHECK_DEADLINE_MS = 2_000

export type HealthChecks = Record<string, () => Promise<void>>

export default class MetricsServer {
  private readonly server = createServer((request, response) => {
    this.respond(request, response).catch((error: unknown) => {
      this.sendJson(response, 500, { status: 'error', message: toError(error).message })
    })
  })

  constructor(
    private readonly observer: MetricsObserver,
    private readonly checks: HealthChecks,
    private readonly options = { deadlineMs: CHECK_DEADLINE_MS },
  ) {}

  public async start(port: number) {
    try {
      this.server.listen(port)
      await once(this.server, 'listening')
    } catch (error) {
      if (!hasErrorCode(error, ['EADDRINUSE', 'EACCES'])) throw error

      throw new ConfigurationException(`Cannot use port ${port} for metrics. Set METRICS_PORT to a free one`, {
        cause: error,
      })
    }

    return (this.server.address() as AddressInfo).port
  }

  public async stop() {
    if (!this.server.listening) return

    this.server.close()
    this.server.closeAllConnections()
    await once(this.server, 'close')
  }

  private async respond({ url }: IncomingMessage, response: ServerResponse) {
    switch (url) {
      case '/metrics':
        await this.sendMetrics(response)
        break
      case '/health/live':
        this.sendJson(response, 200, { status: 'alive' })
        break
      case '/health/ready':
        await this.sendReadiness(response)
        break
      default:
        this.sendJson(response, 404, { status: 'not found' })
    }
  }

  private async sendMetrics(response: ServerResponse) {
    const { registry } = this.observer
    const metrics = await registry.metrics()

    response.writeHead(200, { 'content-type': registry.contentType }).end(metrics)
  }

  private async sendReadiness(response: ServerResponse) {
    const results = await Promise.all(Object.entries(this.checks).map(([name, check]) => this.findProblem(name, check)))
    const problems = Object.fromEntries(results.filter(result => result !== null))
    const isReady = !Object.keys(problems).length

    this.sendJson(response, isReady ? 200 : 503, { status: isReady ? 'ready' : 'not ready', problems })
  }

  private async findProblem(name: string, check: () => Promise<void>) {
    try {
      await withDeadline(check(), this.options.deadlineMs)

      return null
    } catch (error) {
      return [name, toError(error).message] as const
    }
  }

  private sendJson(response: ServerResponse, status: number, body: object) {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
}
