import { readFile } from 'node:fs/promises'

import {
  DeleteObjectCommand,
  HeadObjectCommand,
  NoSuchBucket,
  NotFound,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'

import { IMAGE_CONTENT_TYPE } from '#src/infrastructure/storage/imageFormat'
import type ThumbnailStorageInterface from '#src/infrastructure/storage/ThumbnailStorageInterface'
import UnavailableException from '#src/shared/exceptions/UnavailableException'

const CONNECTION_TIMEOUT_MS = 5_000
const REQUEST_TIMEOUT_MS = 30_000
const MAX_ATTEMPTS = 3
const OUTAGE_STATUSES = [301, 403, 429]
const OUTAGE_NAMES = ['AuthorizationHeaderMalformed', 'ExpiredToken', 'InvalidBucketName', 'InvalidToken']

export type S3ConnectionOptions = {
  endpoint?: string
  region: string
  forcePathStyle: boolean
}

export type S3StorageOptions = {
  bucket: string
  prefix: string
}

export default class S3Storage implements ThumbnailStorageInterface {
  constructor(
    private readonly client: S3Client,
    private readonly options: S3StorageOptions,
  ) {}

  public get location() {
    const { bucket, prefix } = this.options

    return `s3://${prefix ? `${bucket}/${prefix}` : bucket}`
  }

  public async store(key: string, filePath: string) {
    const content = await readFile(filePath)

    await this.detectOutage(() =>
      this.client.send(
        new PutObjectCommand({ ...this.getLocation(key), Body: content, ContentType: IMAGE_CONTENT_TYPE }),
      ),
    )
  }

  public async exists(key: string) {
    return this.detectOutage(async () => {
      try {
        await this.client.send(new HeadObjectCommand(this.getLocation(key)))

        return true
      } catch (error) {
        if (error instanceof NotFound) return false

        throw error
      }
    })
  }

  public async delete(key: string) {
    await this.detectOutage(() => this.client.send(new DeleteObjectCommand(this.getLocation(key))))
  }

  private getLocation(key: string) {
    const { bucket, prefix } = this.options

    return { Bucket: bucket, Key: prefix ? `${prefix}/${key}` : key }
  }

  private async detectOutage<T>(operation: () => Promise<T>) {
    try {
      return await operation()
    } catch (error) {
      if (!this.isOutage(error)) throw error

      throw new UnavailableException(`Cannot use the S3 bucket ${this.options.bucket}`, { cause: error })
    }
  }

  private isOutage(error: unknown) {
    if (!(error instanceof S3ServiceException) || error instanceof NoSuchBucket) return true

    const { httpStatusCode = 500 } = error.$metadata

    return httpStatusCode >= 500 || OUTAGE_STATUSES.includes(httpStatusCode) || OUTAGE_NAMES.includes(error.name)
  }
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
