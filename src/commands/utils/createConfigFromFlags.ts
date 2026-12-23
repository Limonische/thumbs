import type { AppConfig } from '#src/config'
import { loadConfig } from '#src/config'

export type ConfigFlags = {
  output?: string
  data?: string
  concurrency?: string
  timeout?: string
  interval?: string
  settle?: string
  widths?: string
}

export const createConfigFromFlags = (flags: ConfigFlags, source?: string): AppConfig =>
  loadConfig(
    {
      SOURCE_DIR: source,
      OUTPUT_DIR: flags.output,
      DATA_DIR: flags.data,
      CONCURRENCY: flags.concurrency,
      TIMEOUT_SECONDS: flags.timeout,
      INTERVAL_SECONDS: flags.interval,
      SETTLE_SECONDS: flags.settle,
      THUMBNAIL_WIDTHS: flags.widths,
    },
    process.env,
  )
