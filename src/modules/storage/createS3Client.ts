import { S3Client } from '@aws-sdk/client-s3'

const CONNECTION_TIMEOUT_MS = 5_000
const REQUEST_TIMEOUT_MS = 30_000
const MAX_ATTEMPTS = 3

export type S3ConnectionOptions = {
  endpoint?: string
  region: string
  forcePathStyle: boolean
}

export const createS3Client = (
  { endpoint, region, forcePathStyle }: S3ConnectionOptions,
  { requestTimeoutMs = REQUEST_TIMEOUT_MS, maxAttempts = MAX_ATTEMPTS } = {},
) =>
  new S3Client({
    endpoint,
    region,
    forcePathStyle,
    maxAttempts,
    requestHandler: {
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      requestTimeout: requestTimeoutMs,
      // Without this, the SDK only logs a warning and keeps waiting.
      throwOnRequestTimeout: true,
    },
  })
