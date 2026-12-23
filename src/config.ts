import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'

import { z } from 'zod'

import ConfigurationException from '#src/shared/exceptions/ConfigurationException'

const VIDEO_EXTENSIONS = ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'wmv', 'flv', 'ts', 'm2ts', '3gp']

const MIN_WIDTH = 16
const MAX_WIDTH = 3_840
const MAX_CONCURRENCY = 32
const MAX_TIMER_SECONDS = 2_147_483

const defaultConcurrency = Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(availableParallelism() / 2)))

const path = z.string().transform(value => resolve(value))

const timerSeconds = z.coerce.number().max(MAX_TIMER_SECONDS, `must be at most ${MAX_TIMER_SECONDS} (24 days)`)

const widths = z
  .string()
  .transform(value => value.split(',').map(Number))
  .pipe(z.array(z.number().int().min(MIN_WIDTH).max(MAX_WIDTH)))
  .transform(values => [...new Set(values)].sort((first, second) => first - second))

const settingsSchema = z.object({
  SOURCE_DIR: path.optional(),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  OUTPUT_DIR: path.prefault('thumbnails'),
  S3_BUCKET: z.string().optional(),
  S3_PREFIX: z
    .string()
    .transform(value => value.replace(/^\/+|\/+$/g, ''))
    .default(''),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().optional(),
  AWS_REGION: z.string().default('us-east-1'),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  DATA_DIR: path.prefault('.thumbs'),
  DATABASE_URL: z.url().optional(),
  REDIS_URL: z.url().optional(),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),
  CONCURRENCY: z.coerce.number().int().min(1).max(MAX_CONCURRENCY).default(defaultConcurrency),
  TIMEOUT_SECONDS: timerSeconds.positive().default(120),
  INTERVAL_SECONDS: timerSeconds.positive().default(60),
  SETTLE_SECONDS: z.coerce.number().min(0).optional(),
  MAX_OUTAGE_SECONDS: z.coerce.number().min(0).default(60),
  SHUTDOWN_SECONDS: timerSeconds.min(0).default(30),
  JOB_LOCK_SECONDS: timerSeconds.positive().default(30),
  METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(9_464),
  VIDEO_EXTENSIONS: z
    .string()
    .transform(value => value.split(',').map(extension => extension.trim().replace(/^\./, '').toLowerCase()))
    .default(VIDEO_EXTENSIONS),
  THUMBNAIL_WIDTHS: widths.prefault('320,640,1280'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
})

export type SettingName = keyof z.input<typeof settingsSchema>

export type Flags = Partial<Record<SettingName, string>>

type Settings = z.output<typeof settingsSchema>

const createStorageConfig = (settings: Settings) => {
  switch (settings.STORAGE_DRIVER) {
    case 'local':
      return { driver: settings.STORAGE_DRIVER, outputDir: settings.OUTPUT_DIR }
    case 's3':
      if (!settings.S3_BUCKET) throw new ConfigurationException('S3_BUCKET is required when STORAGE_DRIVER is s3')

      return {
        driver: settings.STORAGE_DRIVER,
        bucket: settings.S3_BUCKET,
        prefix: settings.S3_PREFIX,
        endpoint: settings.S3_ENDPOINT,
        region: settings.S3_REGION ?? settings.AWS_REGION,
        forcePathStyle: settings.S3_FORCE_PATH_STYLE,
      }
  }
}

const createConfig = (settings: Settings) => ({
  sourceDir: settings.SOURCE_DIR,
  storage: createStorageConfig(settings),
  dataDir: settings.DATA_DIR,
  databaseUrl: settings.DATABASE_URL,
  redisUrl: settings.REDIS_URL,
  ffmpegPath: settings.FFMPEG_PATH,
  ffprobePath: settings.FFPROBE_PATH,
  concurrency: settings.CONCURRENCY,
  timeoutMs: settings.TIMEOUT_SECONDS * 1_000,
  intervalMs: settings.INTERVAL_SECONDS * 1_000,
  settleMs: settings.SETTLE_SECONDS === undefined ? undefined : settings.SETTLE_SECONDS * 1_000,
  maxOutageMs: settings.MAX_OUTAGE_SECONDS * 1_000,
  shutdownMs: settings.SHUTDOWN_SECONDS * 1_000,
  jobLockMs: settings.JOB_LOCK_SECONDS * 1_000,
  metricsPort: settings.METRICS_PORT,
  extensions: settings.VIDEO_EXTENSIONS,
  widths: settings.THUMBNAIL_WIDTHS,
  logLevel: settings.LOG_LEVEL,
})

export type AppConfig = ReturnType<typeof createConfig>

const omitEmpty = (values: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value))

export const loadConfig = (flags: Flags, environment: Record<string, string | undefined>): AppConfig => {
  const { data, error } = settingsSchema.safeParse({ ...omitEmpty(environment), ...omitEmpty(flags) })

  if (!error) return createConfig(data)

  const problems = error.issues.map(({ path: [name], message }) => `${String(name)}: ${message}`)

  throw new ConfigurationException(problems.join('. '))
}

export const requireSourceDir = ({ sourceDir }: AppConfig) => {
  if (!sourceDir) throw new ConfigurationException('Give the source folder as an argument, or set SOURCE_DIR')

  return sourceDir
}

export const requireDatabaseUrl = ({ databaseUrl }: AppConfig) => {
  if (!databaseUrl)
    throw new ConfigurationException(
      'Set DATABASE_URL to a Postgres database, or use "thumbs run", which works without',
    )

  return databaseUrl
}

export const requireRedisUrl = (config: AppConfig) => {
  requireDatabaseUrl(config)

  if (!config.redisUrl)
    throw new ConfigurationException('Set REDIS_URL, or use "thumbs run", which works without Redis')

  return config.redisUrl
}
