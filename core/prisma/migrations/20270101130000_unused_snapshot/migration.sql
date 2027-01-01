-- Provider snapshots nothing uses any more, kept until the provider lets them be deleted.
CREATE TABLE "UnusedSnapshot" (
    "id" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "tryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnusedSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UnusedSnapshot_credentialId_externalId_key" ON "UnusedSnapshot"("credentialId", "externalId");
CREATE INDEX "UnusedSnapshot_tryAt_idx" ON "UnusedSnapshot"("tryAt");
ALTER TABLE "UnusedSnapshot" ADD CONSTRAINT "UnusedSnapshot_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "ProviderCredential"("id") ON DELETE CASCADE ON UPDATE CASCADE;
