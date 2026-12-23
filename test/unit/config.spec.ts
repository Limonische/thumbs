import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { loadConfig, requireRedisUrl, requireSourceDir } from '#src/config'
import ConfigurationException from '#src/shared/exceptions/ConfigurationException'

describe('loadConfig', () => {
  it('has defaults for everything but the source folder', () => {
    expect(loadConfig({}, {})).toMatchObject({
      sourceDir: undefined,
      storage: { driver: 'local', outputDir: resolve('thumbnails') },
      dataDir: resolve('.thumbs'),
      databaseUrl: undefined,
      redisUrl: undefined,
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      concurrency: Math.min(32, Math.max(1, Math.floor(availableParallelism() / 2))),
      timeoutMs: 120_000,
      widths: [320, 640, 1_280],
      logLevel: 'info',
    })
    expect(loadConfig({}, {}).extensions).toContain('mp4')
  })

  it('does not take TypeScript files for videos, unless asked to', () => {
    expect(loadConfig({}, {}).extensions).not.toContain('ts')
    expect(loadConfig({}, { VIDEO_EXTENSIONS: 'mp4,ts' }).extensions).toEqual(['mp4', 'ts'])
  })

  it('prefers flags over the environment', () => {
    const config = loadConfig({ OUTPUT_DIR: '/flag' }, { OUTPUT_DIR: '/environment', DATA_DIR: '/data' })

    expect(config).toMatchObject({ storage: { outputDir: '/flag' }, dataDir: '/data' })
  })

  it('treats empty values as missing', () => {
    expect(loadConfig({}, { FFMPEG_PATH: '', DATABASE_URL: '' })).toMatchObject({
      ffmpegPath: 'ffmpeg',
      databaseUrl: undefined,
    })
  })

  it('reads lists and numbers', () => {
    expect(loadConfig({}, { VIDEO_EXTENSIONS: 'MP4, .mov', CONCURRENCY: '3', TIMEOUT_SECONDS: '5' })).toMatchObject({
      extensions: ['mp4', 'mov'],
      concurrency: 3,
      timeoutMs: 5_000,
    })
  })

  it('sorts the thumbnail widths and ignores repeated ones', () => {
    expect(loadConfig({}, { THUMBNAIL_WIDTHS: '640, 320,640' }).widths).toEqual([320, 640])
  })

  it('reads the S3 settings', () => {
    const environment = { STORAGE_DRIVER: 's3', S3_BUCKET: 'thumbnails', S3_PREFIX: '/previews/' }

    expect(loadConfig({}, environment).storage).toEqual({
      driver: 's3',
      bucket: 'thumbnails',
      prefix: 'previews',
      endpoint: undefined,
      region: 'us-east-1',
      forcePathStyle: false,
    })
    expect(
      loadConfig({}, { ...environment, S3_ENDPOINT: 'http://localhost:8333', S3_FORCE_PATH_STYLE: 'true' }).storage,
    ).toMatchObject({ endpoint: 'http://localhost:8333', forcePathStyle: true })
  })

  it('uses the usual AWS region unless S3_REGION is set', () => {
    const environment = { STORAGE_DRIVER: 's3', S3_BUCKET: 'thumbnails', AWS_REGION: 'eu-west-1' }

    expect(loadConfig({}, environment).storage).toMatchObject({ region: 'eu-west-1' })
    expect(loadConfig({}, { ...environment, S3_REGION: 'eu-north-1' }).storage).toMatchObject({ region: 'eu-north-1' })
  })

  it('requires a bucket for S3', () => {
    expect(() => loadConfig({}, { STORAGE_DRIVER: 's3' })).toThrow('S3_BUCKET')
  })

  it.each([
    ['THUMBNAIL_WIDTHS', '0'],
    ['THUMBNAIL_WIDTHS', '640,'],
    ['THUMBNAIL_WIDTHS', '640,wide'],
    ['THUMBNAIL_WIDTHS', '3841'],
    ['CONCURRENCY', '0'],
    ['CONCURRENCY', '33'],
    ['CONCURRENCY', 'many'],
    ['TIMEOUT_SECONDS', '-1'],
    ['TIMEOUT_SECONDS', '2147484'],
    ['INTERVAL_SECONDS', '2147484'],
    ['SHUTDOWN_SECONDS', '2147484'],
    ['JOB_LOCK_SECONDS', '2147484'],
    ['STORAGE_DRIVER', 'ftp'],
    ['LOG_LEVEL', 'loud'],
  ])('rejects %s=%s and names the setting', (name, value) => {
    expect(() => loadConfig({}, { [name]: value })).toThrow(ConfigurationException)
    expect(() => loadConfig({}, { [name]: value })).toThrow(name)
  })

  it('accepts the longest duration that a timer can measure', () => {
    expect(loadConfig({ TIMEOUT_SECONDS: '2147483' }, {}).timeoutMs).toBeLessThan(2 ** 31)
  })

  it('requires a source folder where one is needed', () => {
    expect(requireSourceDir(loadConfig({ SOURCE_DIR: 'videos' }, {}))).toBe(resolve('videos'))
    expect(() => requireSourceDir(loadConfig({}, {}))).toThrow('SOURCE_DIR')
  })

  it.each([
    ['DATABASE_URL', {}],
    ['REDIS_URL', { DATABASE_URL: 'postgres://localhost/thumbs' }],
  ])('names the command that works without %s', (name, environment) => {
    expect(() => requireRedisUrl(loadConfig({}, environment))).toThrow(name)
    expect(() => requireRedisUrl(loadConfig({}, environment))).toThrow('thumbs run')
  })
})
