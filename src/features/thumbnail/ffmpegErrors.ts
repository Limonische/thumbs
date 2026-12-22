const PERMANENT_ERRORS = [
  'moov atom not found',
  'does not contain any stream',
  'Invalid data found when processing input',
]

const DISK_ERRORS = ['No space left on device', 'Disk quota exceeded', 'Read-only file system']

const MAX_LENGTH = 4_096

export const cleanErrorOutput = (errorOutput: string) => errorOutput.replaceAll('\0', '').slice(-MAX_LENGTH)

export const findPermanentError = (errorOutput: string) =>
  PERMANENT_ERRORS.find(message => errorOutput.includes(message))

export const findDiskError = (errorOutput: string) => DISK_ERRORS.find(message => errorOutput.includes(message))

export const getLastLine = (errorOutput: string) => errorOutput.trim().split('\n').at(-1)?.trim()
