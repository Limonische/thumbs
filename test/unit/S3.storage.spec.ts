import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { RequestListener, Server } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { createS3Client } from '#src/modules/storage/createS3Client'
import S3Storage from '#src/modules/storage/S3.storage'

const createErrorBody = (code: string) =>
  `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`

describe('S3Storage', () => {
  let folder: string
  let filePath: string
  let server: Server
  let storage: S3Storage
  let respond: RequestListener

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-s3-'))
    filePath = join(folder, 'thumbnail.jpg')
    await writeFile(filePath, 'image')
  })

  beforeEach(async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'key')
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'secret')
    server = createServer((request, response) => {
      request.resume()
      respond(request, response)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

    const { port } = server.address() as AddressInfo
    const client = createS3Client(
      { endpoint: `http://127.0.0.1:${port}`, region: 'us-east-1', forcePathStyle: true },
      { requestTimeoutMs: 100, maxAttempts: 1 },
    )

    storage = new S3Storage(client, { bucket: 'thumbnails', prefix: 'previews' })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    server.closeAllConnections()
    server.close()
  })

  afterAll(async () => {
    await rm(folder, { recursive: true })
  })

  const respondWith = (status: number, code: string) => {
    respond = (_, response) => {
      response.writeHead(status, { 'content-type': 'application/xml' }).end(createErrorBody(code))
    }
  }

  it.each([
    { prefix: 'previews', location: 's3://thumbnails/previews' },
    { prefix: '', location: 's3://thumbnails' },
  ])('is located at $location', ({ prefix, location }) => {
    const client = createS3Client({ region: 'us-east-1', forcePathStyle: true })

    expect(new S3Storage(client, { bucket: 'thumbnails', prefix }).location).toBe(location)
  })

  it.each([
    [500, 'InternalError'],
    [503, 'SlowDown'],
    [429, 'TooManyRequests'],
    [403, 'AccessDenied'],
    [404, 'NoSuchBucket'],
    [301, 'PermanentRedirect'],
    [400, 'AuthorizationHeaderMalformed'],
    [400, 'ExpiredToken'],
    [400, 'InvalidToken'],
  ])('reports status %i (%s) as an outage', async (status, code) => {
    respondWith(status, code)

    await expect(storage.store('a.jpg', filePath)).rejects.toThrow(UnavailableException)
  })

  it('fails for one video when its key is not accepted', async () => {
    respondWith(400, 'KeyTooLongError')

    const storing = storage.store('a.jpg', filePath)

    await expect(storing).rejects.toThrow('KeyTooLongError')
    await expect(storing).rejects.not.toThrow(UnavailableException)
  })

  it('reports an unreachable server as an outage', async () => {
    server.close()

    await expect(storage.exists('a.jpg')).rejects.toThrow(UnavailableException)
  })

  it('reports a server that does not answer as an outage', async () => {
    respond = () => undefined

    await expect(storage.store('a.jpg', filePath)).rejects.toThrow(UnavailableException)
  })

  it('puts the prefix before the key', async () => {
    const urls: (string | undefined)[] = []

    respond = ({ url }, response) => {
      urls.push(url)
      response.writeHead(200).end()
    }
    await storage.store('trips/a.mp4.jpg', filePath)

    expect(urls).toEqual([expect.stringMatching(/^\/thumbnails\/previews\/trips\/a\.mp4\.jpg(\?|$)/)])
  })
})
