CREATE TABLE "SlackDelivery" (
  "key" TEXT PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "body" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseUntil" TIMESTAMP(3),
  "leaseId" TEXT,
  "finishedAt" TIMESTAMP(3),
  "result" TEXT
);
CREATE INDEX "SlackDelivery_finishedAt_availableAt_idx" ON "SlackDelivery"("finishedAt", "availableAt");
CREATE INDEX "SlackDelivery_scope_finishedAt_createdAt_idx" ON "SlackDelivery"("scope", "finishedAt", "createdAt");
