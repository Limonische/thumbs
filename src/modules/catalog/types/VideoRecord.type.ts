import type { videos } from '#src/modules/database/Database.schema'

export type VideoRecord = typeof videos.$inferSelect
