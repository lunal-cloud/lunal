-- Signing in to Lunal from a terminal: codes waiting to be approved, and the terminals signed in.
CREATE TABLE "CliLogin" (
    "id" TEXT NOT NULL,
    "deviceHash" TEXT NOT NULL,
    "userCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "userId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CliLogin_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CliLogin_deviceHash_key" ON "CliLogin"("deviceHash");
CREATE UNIQUE INDEX "CliLogin_userCode_key" ON "CliLogin"("userCode");
CREATE INDEX "CliLogin_expiresAt_idx" ON "CliLogin"("expiresAt");
ALTER TABLE "CliLogin" ADD CONSTRAINT "CliLogin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CliSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CliSession_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CliSession_tokenHash_key" ON "CliSession"("tokenHash");
CREATE INDEX "CliSession_userId_idx" ON "CliSession"("userId");
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
