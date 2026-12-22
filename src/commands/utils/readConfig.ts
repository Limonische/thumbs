import type { Command } from 'commander'

import type { AppConfig } from '#src/common/config/App.config'
import { loadConfig } from '#src/common/config/App.config'

export type ConfigFlags = {
  output?: string
  data?: string
  concurrency?: string
  timeout?: string
  interval?: string
  settle?: string
}

export const addSourceArgument = (command: Command) => command.argument('[source]', 'folder with videos (SOURCE_DIR)')

export const addOutputOption = (command: Command) =>
  command.option('-o, --output <folder>', 'where thumbnails are stored (OUTPUT_DIR, default ./thumbnails)')

export const addDataOption = (command: Command) =>
  command.option('--data <folder>', 'where the embedded database is kept (DATA_DIR, default ./.thumbs)')

export const addProcessingOptions = (command: Command) =>
  command
    .option('-c, --concurrency <count>', 'videos to process at once (CONCURRENCY)')
    .option('--timeout <seconds>', 'time limit per video (TIMEOUT_SECONDS, default 120)')

export const addScanOptions = (command: Command) =>
  command
    .option('--verify', 'also restore thumbnails missing from storage', false)
    .option('--relocate', 'accept that the source folder has moved', false)
    .option('-w, --watch', 'keep scanning for new and changed videos', false)
    .option('--interval <seconds>', 'pause between scans with --watch (INTERVAL_SECONDS, default 60)')
    .option(
      '--settle <seconds>',
      'age a file must have before it is processed (SETTLE_SECONDS, default 10 with --watch)',
    )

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
