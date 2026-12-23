import { sql } from 'drizzle-orm'
import { bigint, check, index, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

import AttemptResult from '#src/infrastructure/database/AttemptResult'
import VideoStatus from '#src/infrastructure/database/VideoStatus'

export const videoStatus = pgEnum('videoStatus', VideoStatus)

export const attemptResult = pgEnum('attemptResult', AttemptResult)

export const sources = pgTable(
  'sources',
  {
    id: integer().primaryKey().default(1),
    path: text().notNull(),
    libraryId: uuid().notNull().defaultRandom(),
  },
  table => [check('sources_single_row', sql`${table.id} = 1`)],
)

export const videos = pgTable(
  'videos',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    path: text().notNull().unique(),
    size: bigint({ mode: 'number' }).notNull(),
    modifiedAt: bigint({ mode: 'number' }).notNull(),
    status: videoStatus().notNull().default(VideoStatus.PENDING),
    thumbnailWidths: integer().array().notNull().default([]),
    thumbnailKeys: text().array().notNull().default([]),
    thumbnailLocation: text(),
    lastError: text(),
    unfinishedAttempts: integer().notNull().default(0),
    foundAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    missingSince: timestamp({ withTimezone: true }),
  },
  table => [index().on(table.status), index().on(table.missingSince)],
)

export const attempts = pgTable(
  'attempts',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    videoId: bigint({ mode: 'number' })
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    size: bigint({ mode: 'number' }).notNull(),
    modifiedAt: bigint({ mode: 'number' }).notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    durationMs: integer(),
    result: attemptResult(),
    errorOutput: text(),
  },
  table => [index().on(table.videoId)],
)

export type Source = typeof sources.$inferSelect

export type VideoRecord = typeof videos.$inferSelect
