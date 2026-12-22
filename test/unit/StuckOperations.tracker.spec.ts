import { expect, it } from 'vitest'

import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'

it('is unavailable at the limit and recovers when operations settle', async () => {
  const stuck = new StuckOperationsTracker(2)
  const [first, second] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]

  stuck.track(first.promise)
  await expect(stuck.assertAvailable()).resolves.toBeUndefined()

  stuck.track(second.promise)
  expect(stuck.count).toBe(2)
  expect(stuck.isLimitReached).toBe(true)
  await expect(stuck.assertAvailable()).rejects.toThrow(UnavailableException)

  second.reject(new Error('disconnected'))
  await expect.poll(() => stuck.count).toBe(1)
  await expect(stuck.assertAvailable()).resolves.toBeUndefined()
})
