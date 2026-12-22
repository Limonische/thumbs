ALTER TABLE "videos" RENAME COLUMN "lastSeenAt" TO "foundAt";--> statement-breakpoint
DROP INDEX "videos_lastSeenAt_index";