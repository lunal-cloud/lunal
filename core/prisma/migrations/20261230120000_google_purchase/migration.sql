-- The Google Play purchase that bought the Self-host plan, so a refund takes it back and one purchase is one account's.
ALTER TABLE "User" ADD COLUMN "googlePurchaseToken" TEXT;
CREATE UNIQUE INDEX "User_googlePurchaseToken_key" ON "User"("googlePurchaseToken");
