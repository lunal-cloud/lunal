-- The Self-host license is sold through Tiun where it can sell: the Tiun account that bought it.
ALTER TABLE "User" ADD COLUMN "tiunUserId" TEXT;
CREATE UNIQUE INDEX "User_tiunUserId_key" ON "User"("tiunUserId");
