ALTER TABLE "activity" ADD COLUMN "visibility" text;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "default_task_visibility" text DEFAULT 'internal' NOT NULL;--> statement-breakpoint
-- Existing tasks predate this column and were never hidden, so the ADD
-- COLUMN default backfills them to 'shared'. Only inserts going forward
-- should default to 'internal'; that switch happens in the next statement
-- so it does not apply to the backfill above.
ALTER TABLE "task" ADD COLUMN "visibility" text DEFAULT 'shared' NOT NULL;--> statement-breakpoint
ALTER TABLE "task" ALTER COLUMN "visibility" SET DEFAULT 'internal';--> statement-breakpoint
-- Backfill existing comment activities before the check constraint below
-- would otherwise reject their NULL visibility.
UPDATE "activity" SET "visibility" = 'shared' WHERE "type" = 'comment';--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_comment_visibility_check" CHECK ("activity"."type" <> 'comment' OR "activity"."visibility" IS NOT NULL);
