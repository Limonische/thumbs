import InterruptedException from '#src/common/exceptions/Interrupted.exception'

export const abortable = async <T>(operation: Promise<T>, signal: AbortSignal) => {
  if (signal.aborted) throw new InterruptedException()

  const { promise: aborted, reject } = Promise.withResolvers<never>()
  const onAbort = () => {
    reject(new InterruptedException())
  }

  signal.addEventListener('abort', onAbort)

  try {
    return await Promise.race([operation, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
