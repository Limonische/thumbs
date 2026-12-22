import type { sources } from '#src/modules/database/Database.schema'

export type Source = typeof sources.$inferSelect
