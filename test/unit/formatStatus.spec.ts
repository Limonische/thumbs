import { describe, expect, it } from 'vitest'

import { formatStatus } from '#src/commands/utils/formatStatus'

const counts = { done: 1_204, pending: 3, failed: 2 }

describe('formatStatus', () => {
  it('lists the counts and aligns the failures', () => {
    const failures = [
      { path: 'a.mp4', error: 'moov atom not found', attempts: 1 },
      { path: 'trips/b.mkv', error: 'timed out', attempts: 3 },
    ]

    expect(formatStatus(counts, failures)).toBe(
      [
        '1,204 done   3 pending   2 failed',
        '  a.mp4        moov atom not found   1 attempt',
        '  trips/b.mkv  timed out             3 attempts',
      ].join('\n'),
    )
  })

  it('says how many failures are not listed', () => {
    const failures = [{ path: 'a.mp4', error: 'timed out', attempts: 3 }]

    expect(
      formatStatus({ ...counts, failed: 21 }, failures)
        .split('\n')
        .at(-1),
    ).toBe('  and 20 more')
  })

  it('shows only the counts when nothing failed', () => {
    expect(formatStatus({ done: 1, pending: 0, failed: 0 }, [])).toBe('1 done   0 pending   0 failed')
  })
})
