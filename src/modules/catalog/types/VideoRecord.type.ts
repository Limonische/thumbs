import type { videos } from '#src/modules/catalog/Catalog.schema'

export type VideoRecord = typeof videos.$inferSelect
