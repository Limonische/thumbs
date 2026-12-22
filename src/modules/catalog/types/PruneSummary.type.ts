export type PruneSummary = {
  removable: string[]
  storedElsewhere: string[]
  removed: number
  failed: number
  isBlocked: boolean
  missing: number
  total: number
}
