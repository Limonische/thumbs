import type { AppConfig } from '#src/common/App.config'
import { loadConfig } from '#src/common/App.config'

export type ConfigFlags = {
  output?: string
  data?: string
  concurrency?: string
  timeout?: string
  interval?: string
  settle?: string
}

export const readConfig = (flags: ConfigFlags, source?: string): AppConfig =>
  loadConfig(
    {
      SOURCE_DIR: source,
      OUTPUT_DIR: flags.output,
      DATA_DIR: flags.data,
      CONCURRENCY: flags.concurrency,
      TIMEOUT_SECONDS: flags.timeout,
      INTERVAL_SECONDS: flags.interval,
      SETTLE_SECONDS: flags.settle,
    },
    process.env,
  )
