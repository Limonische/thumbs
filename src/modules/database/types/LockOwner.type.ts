import { z } from 'zod'

export const lockOwnerSchema = z.object({
  token: z.string(),
  host: z.string(),
  processId: z.number().int(),
  startedAt: z.string(),
})

export type LockOwner = z.output<typeof lockOwnerSchema>
