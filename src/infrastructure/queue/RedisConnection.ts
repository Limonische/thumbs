import type { RedisOptions } from 'ioredis'
import { Redis } from 'ioredis'
import type { Logger } from 'pino'

import ConfigurationException from '#src/shared/exceptions/ConfigurationException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import { settlesWithin } from '#src/shared/utils/waiting'

const PING_DEADLINE_MS = 5_000
const REFUSED_LOGIN = /\b(NOAUTH|WRONGPASS|NOPERM)\b/

export const createQueueName = (libraryId: string) => `thumbnails-v2-${libraryId}`

export default class RedisConnection {
  public readonly client: Redis

  private isLost = false

  constructor(
    private readonly redisUrl: string,
    options: Pick<RedisOptions, 'maxRetriesPerRequest'>,
    private readonly logger?: Logger,
  ) {
    this.client = new Redis(redisUrl, options)
    this.client.on('error', error => {
      this.reportLoss(error)
    })
    this.client.on('ready', () => {
      this.reportRecovery()
    })
  }

  public async ping() {
    const { host } = new URL(this.redisUrl)
    const pinging = this.client.ping()

    if (!(await settlesWithin(pinging, PING_DEADLINE_MS))) {
      throw new UnavailableException(`Redis at ${host} did not respond`)
    }

    try {
      await pinging
    } catch (cause) {
      if (REFUSED_LOGIN.test(String(cause))) {
        throw new ConfigurationException(`Redis at ${host} refused the login. Check REDIS_URL`, { cause })
      }

      throw new UnavailableException(`Cannot use Redis at ${host}`, { cause })
    }
  }

  public close() {
    this.client.disconnect()
  }

  public readonly reportQueueError = (error: Error) => {
    if (this.client.status === 'ready') this.logger?.warn({ error }, 'The queue reported an error')
  }

  private reportLoss(error: Error) {
    if (!this.isLost) this.logger?.warn({ error }, 'Cannot reach Redis')

    this.isLost = true
  }

  private reportRecovery() {
    if (this.isLost) this.logger?.info('Connected to Redis again')

    this.isLost = false
  }
}

export const assertRedisAvailable = async (redisUrl: string) => {
  const connection = new RedisConnection(redisUrl, {})

  try {
    await connection.ping()
  } finally {
    connection.close()
  }
}
