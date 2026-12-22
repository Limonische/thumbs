import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { RedisContainer } from '@testcontainers/redis'
import { GenericContainer, Wait } from 'testcontainers'

export const startRedis = () => new RedisContainer('redis:8-alpine').start()

export const startRedisWithPassword = (password: string) =>
  new RedisContainer('redis:8-alpine').withPassword(password).start()

export const startPostgres = () => new PostgreSqlContainer('postgres:17-alpine').start()

export const S3_CREDENTIALS = { AWS_ACCESS_KEY_ID: 'thumbs', AWS_SECRET_ACCESS_KEY: 'thumbs-secret' }

const S3_PORT = 8_333

export const startS3 = async (bucket: string) => {
  const container = await new GenericContainer('chrislusf/seaweedfs:4.59')
    .withCommand(['server', '-s3', '-dir=/data', '-ip=127.0.0.1', '-ip.bind=0.0.0.0'])
    .withEnvironment(S3_CREDENTIALS)
    .withExposedPorts(S3_PORT)
    .withWaitStrategy(Wait.forHttp('/status', S3_PORT))
    .start()

  const host = container.getHost()
  const port = container.getMappedPort(S3_PORT)
  const endpoint = `http://${host}:${port}`
  const client = new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: S3_CREDENTIALS.AWS_ACCESS_KEY_ID,
      secretAccessKey: S3_CREDENTIALS.AWS_SECRET_ACCESS_KEY,
    },
  })

  await client.send(new CreateBucketCommand({ Bucket: bucket }))

  return {
    host,
    port,
    endpoint,
    client,
    stop: async () => {
      client.destroy()
      await container.stop()
    },
  }
}

export type StartedS3 = Awaited<ReturnType<typeof startS3>>
