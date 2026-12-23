import { toError } from '#src/shared/utils/errors'

export const abortable = async <T>(operation: Promise<T>, signal: AbortSignal) => {
  signal.throwIfAborted()

  const { promise: aborted, reject } = Promise.withResolvers<never>()
  const onAbort = () => {
    reject(toError(signal.reason))
  }

  signal.addEventListener('abort', onAbort)

  try {
    return await Promise.race([operation, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export const delay = async (durationMs: number, signal?: AbortSignal) => {
  signal?.throwIfAborted()

  const { promise, resolve, reject } = Promise.withResolvers<undefined>()

  const timer = setTimeout(() => {
    resolve(undefined)
  }, durationMs)
  const onAbort = () => {
    reject(toError(signal?.reason))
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

  const settled = operation.then(
    () => true,
    () => true,
  )
  const elapsed = delay(durationMs, timer.signal).then(
    () => false,
    () => false,
  )
  const outcome = Promise.race([settled, elapsed])

  try {
    // Not AbortSignal.any(), because in Node every combined signal leaves an entry behind on the original one.
    return await (signal ? abortable(outcome, signal) : outcome)
  } finally {
    timer.abort()
  }
}

export const withDeadline = async <T>(operation: Promise<T>, deadlineMs: number) => {
  if (!(await settlesWithin(operation, deadlineMs))) throw new Error(`No answer within ${deadlineMs / 1_000} seconds`)

  return operation
}
