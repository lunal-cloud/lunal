-- The App Store purchase that bought the Self-host plan, so a refund takes it back and one purchase is one account's.
ALTER TABLE "User" ADD COLUMN "appleTransactionId" TEXT;
CREATE UNIQUE INDEX "User_appleTransactionId_key" ON "User"("appleTransactionId");
