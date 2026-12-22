import { delay } from '#src/common/utils/delay'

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
