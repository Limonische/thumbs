export const hasErrorCode = (error: unknown, codes: readonly string[]) =>
  error instanceof Error && 'code' in error && codes.includes(String(error.code))

export const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))
