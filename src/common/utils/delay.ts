import InterruptedException from '#src/common/exceptions/Interrupted.exception'

export const delay = async (durationMs: number, signal?: AbortSignal) => {
  if (signal?.aborted) throw new InterruptedException()

  const { promise, resolve, reject } = Promise.withResolvers<undefined>()

  const timer = setTimeout(() => {
    resolve(undefined)
  }, durationMs)
  const onAbort = () => {
    reject(new InterruptedException())
  }

  signal?.addEventListener('abort', onAbort)

  try {
    await promise
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
