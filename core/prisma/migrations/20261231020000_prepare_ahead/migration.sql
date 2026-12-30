-- Getting sandboxes ready before a task asks for them: whether a user has it on, and which sandboxes are for that.
ALTER TABLE "User" ADD COLUMN "prepareAhead" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Sandbox" ADD COLUMN "purpose" TEXT;
CREATE INDEX "Sandbox_purpose_status_idx" ON "Sandbox"("purpose", "status");

-- An environment's saved machine is per machine size, and says when it was saved. (Nothing has written this table yet.)
ALTER TABLE "EnvironmentSnapshot" ADD COLUMN "size" TEXT NOT NULL DEFAULT '', ADD COLUMN "builtAt" TIMESTAMP(3);
DROP INDEX "EnvironmentSnapshot_environmentId_credentialId_key";
CREATE UNIQUE INDEX "EnvironmentSnapshot_environmentId_credentialId_size_key" ON "EnvironmentSnapshot"("environmentId", "credentialId", "size");
