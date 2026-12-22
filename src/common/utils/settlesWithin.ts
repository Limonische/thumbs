import { setTimeout as sleep } from 'node:timers/promises'

export const settlesWithin = async (operation: Promise<unknown>, durationMs: number) => {
  const timer = new AbortController()

  try {
    return await Promise.race([
      operation.then(
        () => true,
        () => true,
      ),
      sleep(durationMs, false, { signal: timer.signal }),
    ])
  } finally {
    timer.abort()
  }
}
