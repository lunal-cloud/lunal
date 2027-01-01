CREATE TABLE "SlackInputNotice" (
    "id" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "slackUserId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "linkVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SlackInputNotice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SlackInputNotice_bindingId_fkey" FOREIGN KEY ("bindingId")
        REFERENCES "SlackTaskBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SlackInputNotice_request_link_key"
    ON "SlackInputNotice"("bindingId", "runId", "requestId", "linkId", "linkVersion");
