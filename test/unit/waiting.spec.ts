import { describe, expect, it } from 'vitest'

import { abortable, delay } from '#src/shared/utils/waiting'

const reason = new Error('the disk is full')

describe.each<[string, (signal: AbortSignal) => Promise<unknown>]>([
  ['abortable', signal => abortable(new Promise(() => undefined), signal)],
  ['delay', signal => delay(60_000, signal)],
])('%s', (_name, wait) => {
  it('throws the reason of a signal that is already aborted', async () => {
    await expect(wait(AbortSignal.abort(reason))).rejects.toBe(reason)
  })

  it('throws the reason when the signal is aborted while waiting', async () => {
    const controller = new AbortController()
    const waiting = wait(controller.signal)

    controller.abort(reason)

    await expect(waiting).rejects.toBe(reason)
  })
})
