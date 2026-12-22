export type FrameStatistics = {
  brightness: number
  darkest: number
  brightest: number
  saturation: number
  detail: number
}

const STATISTIC_KEYS: Record<keyof FrameStatistics, string> = {
  brightness: 'signalstats.YAVG',
  darkest: 'signalstats.YLOW',
  brightest: 'signalstats.YHIGH',
  saturation: 'signalstats.SATAVG',
  detail: 'entropy.normalized_entropy.normal.Y',
}

const TOO_DARK = 20
const BRIGHT_ENOUGH = 70
const BRIGHT = 200
const TOO_BRIGHT = 245
const STRONG_CONTRAST = 180
const STRONG_SATURATION = 35
const MIN_VISIBILITY = 0.01

const limit = (value: number) => Math.min(1, Math.max(0, value))

const scoreVisibility = (brightness: number) => {
  const lightness = limit((brightness - TOO_DARK) / (BRIGHT_ENOUGH - TOO_DARK))
  const softness = limit((TOO_BRIGHT - brightness) / (TOO_BRIGHT - BRIGHT))

  return Math.max(MIN_VISIBILITY, lightness * softness)
}

export const parseFrameStatistics = (output: string): FrameStatistics | null => {
  const values = new Map(
    output.split('\n').map(line => line.trim().replace('lavfi.', '').split('=') as [string, string]),
  )
  const entries = Object.entries(STATISTIC_KEYS).map(([name, key]) => [name, Number(values.get(key) ?? NaN)] as const)

  if (entries.some(([, value]) => Number.isNaN(value))) return null

  return Object.fromEntries(entries) as FrameStatistics
}

export const scoreFrame = ({ brightness, darkest, brightest, saturation, detail }: FrameStatistics) => {
  const contrast = limit((brightest - darkest) / STRONG_CONTRAST)
  const colour = limit(saturation / STRONG_SATURATION)

  return scoreVisibility(brightness) * detail ** 2 * (0.4 + 0.3 * contrast + 0.3 * colour)
}
