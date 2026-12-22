import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'

import { z } from 'zod'

import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import { VIDEO_EXTENSIONS } from '#src/modules/scanner/constants/VideoExtensions.constant'

const MAX_CONCURRENCY = 32

const defaultConcurrency = Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(availableParallelism() / 2)))

const path = z.string().transform(value => resolve(value))

const settingsSchema = z.object({
  SOURCE_DIR: path.optional(),
  STORAGE_DRIVER: z.enum(['local']).default('local'),
  OUTPUT_DIR: path.prefault('thumbnails'),
  DATA_DIR: path.prefault('.thumbs'),
  DATABASE_URL: z.url().optional(),
  REDIS_URL: z.url().optional(),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  CONCURRENCY: z.coerce.number().int().min(1).max(MAX_CONCURRENCY).default(defaultConcurrency),
  TIMEOUT_SECONDS: z.coerce.number().positive().default(120),
  INTERVAL_SECONDS: z.coerce.number().positive().default(60),
  SETTLE_SECONDS: z.coerce.number().min(0).optional(),
  SHUTDOWN_SECONDS: z.coerce.number().min(0).default(30),
  JOB_LOCK_SECONDS: z.coerce.number().positive().default(30),
  VIDEO_EXTENSIONS: z
    .string()
    .transform(value => value.split(',').map(extension => extension.trim().replace(/^\./, '').toLowerCase()))
    .default(VIDEO_EXTENSIONS),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
})

export type SettingName = keyof z.input<typeof settingsSchema>

export type Flags = Partial<Record<SettingName, string>>

const createConfig = (settings: z.output<typeof settingsSchema>) => ({
  sourceDir: settings.SOURCE_DIR,
  storage: { driver: settings.STORAGE_DRIVER, outputDir: settings.OUTPUT_DIR },
  dataDir: settings.DATA_DIR,
  databaseUrl: settings.DATABASE_URL,
  redisUrl: settings.REDIS_URL,
  ffmpegPath: settings.FFMPEG_PATH,
  concurrency: settings.CONCURRENCY,
  timeoutMs: settings.TIMEOUT_SECONDS * 1_000,
  intervalMs: settings.INTERVAL_SECONDS * 1_000,
  settleMs: settings.SETTLE_SECONDS === undefined ? undefined : settings.SETTLE_SECONDS * 1_000,
  shutdownMs: settings.SHUTDOWN_SECONDS * 1_000,
  jobLockMs: settings.JOB_LOCK_SECONDS * 1_000,
  extensions: settings.VIDEO_EXTENSIONS,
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
  if (!databaseUrl) throw new ConfigurationException('Set DATABASE_URL to a Postgres database')

  return databaseUrl
}

export const requireRedisUrl = (config: AppConfig) => {
  requireDatabaseUrl(config)

  if (!config.redisUrl)
    throw new ConfigurationException('Set REDIS_URL, or use "thumbs run", which works without Redis')

  return config.redisUrl
}
