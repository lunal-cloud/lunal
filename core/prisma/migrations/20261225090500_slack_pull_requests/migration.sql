CREATE TABLE "SlackPullRequest" (
  "id" TEXT PRIMARY KEY,
  "bindingId" TEXT NOT NULL REFERENCES "SlackTaskBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "repository" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "headRepository" TEXT NOT NULL,
  "headBranch" TEXT NOT NULL,
  "cardTs" TEXT,
  "postStartedAt" TIMESTAMP(3),
  "lastCheckedAt" TIMESTAMP(3),
  "cardFingerprint" TEXT,
  "terminal" BOOLEAN NOT NULL DEFAULT FALSE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "SlackPullRequest_bindingId_repository_number_key"
  ON "SlackPullRequest"("bindingId", "repository", "number");
