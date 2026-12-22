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

export const settlesWithin = async (operation: Promise<unknown>, durationMs: number, signal?: AbortSignal) => {
  const timer = new AbortController()
  const stopSignal = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal

  const settled = operation.then(
    () => true,
    () => true,
  )
  const elapsed = delay(durationMs, stopSignal).then(() => false)

  try {
    return await Promise.race([settled, elapsed])
  } finally {
    timer.abort()
  }
}

export const withDeadline = async <T>(operation: Promise<T>, deadlineMs: number) => {
  if (!(await settlesWithin(operation, deadlineMs))) throw new Error(`No answer within ${deadlineMs / 1_000} seconds`)

  return await operation
}
