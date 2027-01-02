import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../lib/prisma.js'
import { requireAuth } from '../middleware/auth.js'

/** What this person did with the web app's announcement cards. The cards themselves, and who gets which, are the web app's (lib/announcements.ts). */
export const announcementsRouter = Router()
announcementsRouter.use(requireAuth)

announcementsRouter.get('/state', async (req, res) => {
  const views = await prisma.announcementView.findMany({
    where: { userId: req.user!.id },
    select: { announcementId: true, views: true, lastSeenAt: true, clickedAt: true, dismissedAt: true },
  })
  res.json({ data: views })
})

const params = z.object({
  id: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  event: z.enum(['seen', 'clicked', 'dismissed']),
})

/** It was on screen (once per page load), its button was pressed, or it was closed. */
announcementsRouter.post('/:id/:event', async (req, res) => {
  const { id: announcementId, event } = params.parse(req.params)
  const userId = req.user!.id
  const now = new Date()
  const change = event === 'clicked' ? { clickedAt: now } : event === 'dismissed' ? { dismissedAt: now } : null
  await prisma.announcementView.upsert({
    where: { userId_announcementId: { userId, announcementId } },
    // Pressed or closed before its "seen" got here: seen all the same.
    create: { userId, announcementId, views: 1, ...change },
    update: { lastSeenAt: now, ...(change ?? { views: { increment: 1 } }) },
  })
  res.status(204).end()
})
