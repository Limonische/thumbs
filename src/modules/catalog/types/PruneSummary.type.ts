export type PruneSummary = {
  removable: string[]
  removed: number
  failed: number
  isBlocked: boolean
  missing: number
  total: number
}
