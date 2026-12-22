import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { RedisContainer } from '@testcontainers/redis'

export const startRedis = () => new RedisContainer('redis:8-alpine').start()

export const startPostgres = () => new PostgreSqlContainer('postgres:17-alpine').start()
