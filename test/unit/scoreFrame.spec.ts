import { describe, expect, it } from 'vitest'

import type { FrameStatistics } from '#src/modules/thumbnail/utils/scoreFrame'
import { parseFrameStatistics, scoreFrame } from '#src/modules/thumbnail/utils/scoreFrame'

const lively: FrameStatistics = { brightness: 104, darkest: 31, brightest: 209, saturation: 35, detail: 0.9 }

describe('scoreFrame', () => {
  it.each<[string, Partial<FrameStatistics>]>([
    ['black', { brightness: 0, darkest: 0, brightest: 0, saturation: 0, detail: 0 }],
    ['dark', { brightness: 25, darkest: 7, brightest: 47 }],
    ['overexposed', { brightness: 240 }],
    ['plain', { darkest: 100, brightest: 104, detail: 0.01 }],
    ['pale', { saturation: 5 }],
    ['flat', { darkest: 90, brightest: 120 }],
  ])('prefers a lively frame over a %s one', (_, changes) => {
    expect(scoreFrame(lively)).toBeGreaterThan(scoreFrame({ ...lively, ...changes }))
  })

  it('prefers a dull but visible frame over a colourful one that is too dark to see', () => {
    const dull = { ...lively, saturation: 5, darkest: 60, brightest: 150 }

    expect(scoreFrame(dull)).toBeGreaterThan(scoreFrame({ ...lively, brightness: 22 }))
  })

  it('still finds the best frame when all of them are dark', () => {
    const dark = { brightness: 12, darkest: 2, brightest: 30, saturation: 4, detail: 0.5 }

    expect(scoreFrame(dark)).toBeGreaterThan(scoreFrame({ ...dark, detail: 0.2 }))
  })
})

describe('parseFrameStatistics', () => {
  const output = [
    'frame:0    pts:0       pts_time:0',
    'lavfi.signalstats.YMIN=0',
    'lavfi.signalstats.YLOW=31',
    'lavfi.signalstats.YAVG=104.551',
    'lavfi.signalstats.YHIGH=209',
    'lavfi.signalstats.SATAVG=34.9847',
    'lavfi.entropy.entropy.normal.Y=7.2',
    'lavfi.entropy.normalized_entropy.normal.Y=0.900001',
    'lavfi.entropy.normalized_entropy.normal.U=0.5',
  ]

  it('reads what ffmpeg measured', () => {
    expect(parseFrameStatistics(output.join('\n'))).toEqual({
      brightness: 104.551,
      darkest: 31,
      brightest: 209,
      saturation: 34.9847,
      detail: 0.900001,
    })
  })

  it.each([
    ['there was no frame', ''],
    ['a value is missing', output.slice(0, -2).join('\n')],
  ])('returns nothing when %s', (_, text) => {
    expect(parseFrameStatistics(text)).toBeNull()
  })
})
