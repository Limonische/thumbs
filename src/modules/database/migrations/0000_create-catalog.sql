CREATE TYPE "public"."attemptResult" AS ENUM('succeeded', 'failed', 'timed-out', 'superseded', 'interrupted');--> statement-breakpoint
CREATE TYPE "public"."videoStatus" AS ENUM('pending', 'done', 'failed');--> statement-breakpoint
CREATE TABLE "attempts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "attempts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"videoId" bigint NOT NULL,
	"size" bigint NOT NULL,
	"modifiedAt" bigint NOT NULL,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"durationMs" integer,
	"result" "attemptResult",
	"errorOutput" text
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"path" text NOT NULL,
	CONSTRAINT "sources_single_row" CHECK ("sources"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "videos" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "videos_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"path" text NOT NULL,
	"size" bigint NOT NULL,
	"modifiedAt" bigint NOT NULL,
	"status" "videoStatus" DEFAULT 'pending' NOT NULL,
	"thumbnailKey" text,
	"lastError" text,
	"unfinishedAttempts" integer DEFAULT 0 NOT NULL,
	"lastSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"missingSince" timestamp with time zone,
	CONSTRAINT "videos_path_unique" UNIQUE("path")
);
--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_videoId_videos_id_fk" FOREIGN KEY ("videoId") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attempts_videoId_index" ON "attempts" USING btree ("videoId");--> statement-breakpoint
CREATE INDEX "videos_status_index" ON "videos" USING btree ("status");--> statement-breakpoint
CREATE INDEX "videos_lastSeenAt_index" ON "videos" USING btree ("lastSeenAt");--> statement-breakpoint
CREATE INDEX "videos_missingSince_index" ON "videos" USING btree ("missingSince");