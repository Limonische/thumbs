import { getEventListeners } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { abortable, delay, settlesWithin } from '#src/shared/utils/waiting'

const reason = new Error('the disk is full')

describe.each<[string, (signal: AbortSignal) => Promise<unknown>]>([
  ['abortable', signal => abortable(new Promise(() => undefined), signal)],
  ['delay', signal => delay(60_000, signal)],
  ['settlesWithin', signal => settlesWithin(new Promise(() => undefined), 60_000, signal)],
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

describe('settlesWithin', () => {
  it('leaves nothing behind on a signal that outlives the operation', async () => {
    const { signal } = new AbortController()
    const combine = vi.spyOn(AbortSignal, 'any')

    expect(await settlesWithin(Promise.resolve(), 60_000, signal)).toBe(true)
    expect(await settlesWithin(new Promise(() => undefined), 1, signal)).toBe(false)

    expect(combine).not.toHaveBeenCalled()
    expect(getEventListeners(signal, 'abort')).toEqual([])
  })
})
