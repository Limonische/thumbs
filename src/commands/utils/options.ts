import type { Command } from 'commander'

export type ScanFlags = {
  verify: boolean
  relocate: boolean
  watch: boolean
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
    .option('--widths <pixels>', 'thumbnail widths, separated by commas (THUMBNAIL_WIDTHS, default 320,640,1280)')
    .option('--verify', 'also restore thumbnails missing from storage', false)
    .option('--relocate', 'accept that the source folder has moved', false)
    .option('-w, --watch', 'keep scanning for new and changed videos', false)
    .option('--interval <seconds>', 'pause between scans with --watch (INTERVAL_SECONDS, default 60)')
    .option(
      '--settle <seconds>',
      'age a file must have before it is processed (SETTLE_SECONDS, default 10 with --watch)',
    )
