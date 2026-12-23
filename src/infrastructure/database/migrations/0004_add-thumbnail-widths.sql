ALTER TABLE "videos" ADD COLUMN "thumbnailWidths" integer[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "thumbnailKeys" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
UPDATE "videos" SET "thumbnailKeys" = ARRAY["thumbnailKey"] WHERE "thumbnailKey" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "videos" DROP COLUMN "thumbnailKey";