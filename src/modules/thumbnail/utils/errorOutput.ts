import { PERMANENT_ERRORS } from '#src/modules/thumbnail/constants/PermanentErrors.constant'

const MAX_LENGTH = 4_096

export const cleanErrorOutput = (errorOutput: string) => errorOutput.replaceAll('\0', '').slice(-MAX_LENGTH)

export const findPermanentError = (errorOutput: string) =>
  PERMANENT_ERRORS.find(message => errorOutput.includes(message))

export const getLastLine = (errorOutput: string) => errorOutput.trim().split('\n').at(-1)?.trim()
