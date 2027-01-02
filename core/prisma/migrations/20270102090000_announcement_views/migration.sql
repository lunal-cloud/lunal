-- Who saw each announcement card in the web app, and what they did with it.
CREATE TABLE "AnnouncementView" (
    "userId" TEXT NOT NULL,
    "announcementId" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clickedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),

    CONSTRAINT "AnnouncementView_pkey" PRIMARY KEY ("userId", "announcementId")
);
CREATE INDEX "AnnouncementView_announcementId_idx" ON "AnnouncementView"("announcementId");
ALTER TABLE "AnnouncementView" ADD CONSTRAINT "AnnouncementView_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
