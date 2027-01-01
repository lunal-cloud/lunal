ALTER TABLE "SlackTaskRequest"
  ADD COLUMN "reviewVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "contextPreview" JSONB,
  ADD COLUMN "fileReview" JSONB;
