-- Keep this statement on its own. A concurrent build allows replies to be
-- saved while the index is built and cannot run in a transaction block.
CREATE INDEX CONCURRENTLY "TaskMessage_content_trgm_idx" ON "TaskMessage" USING GIN ("content" gin_trgm_ops);
