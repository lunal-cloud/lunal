import { Router } from 'express'
import { z } from 'zod'
import type { User } from '../generated/prisma/client.js'
import { githubConfigured } from '../lib/github.js'
import { badRequest, unauthorized } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { requireAuth, requireBrowser } from '../middleware/auth.js'
import { deleteUserCompletely } from '../services/account-service.js'
import { hasEmptyProject } from '../services/environment-service.js'
import { syncUserFromClerk } from '../services/user-service.js'

export const authRouter = Router()

const toMeDto = (user: User) => ({
  id: user.id,
  email: user.email,
  firstName: user.firstName,
  lastName: user.lastName,
  imageUrl: user.imageUrl,
  role: user.role,
  createdAt: user.createdAt,
  /** Null until onboarding is done: the app shows it before anything else. */
  onboardedAt: user.onboardedAt,
  heardFrom: user.heardFrom,
})

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ data: toMeDto(req.user!) })
})

/** They changed their name, picture or email in Clerk: reads it again now, not when its webhook comes. */
authRouter.post('/me/sync', requireAuth, async (req, res) => {
  const user = await syncUserFromClerk(req.user!.clerkId)
  if (!user) throw unauthorized()
  res.json({ data: toMeDto(user) })
})

/** `appleCode`: a fresh authorization code from Apple's sheet, for people who sign in with Apple. */
const deleteSchema = z.object({ appleCode: z.string().min(1).max(2000).optional() })

/** Deletes their own account and everything it has, its sign-in included. The apps ask first. */
authRouter.delete('/me', requireAuth, requireBrowser, async (req, res) => {
  const { appleCode } = deleteSchema.parse(req.body ?? {})
  await deleteUserCompletely(req.user!.id, appleCode)
  res.json({ data: { deleted: true } })
})

const onboardingSchema = z.object({
  /** Where they heard of Lunal. */
  heardFrom: z.string().trim().min(1).max(200).optional(),
  /** Finish onboarding: only once everything it asks for is done. */
  complete: z.literal(true).optional(),
})

/** Saves onboarding's answers, and finishes it. */
authRouter.patch('/me/onboarding', requireAuth, async (req, res) => {
  const input = onboardingSchema.parse(req.body)
  const user = req.user!

  if (input.complete) {
    const heardFrom = input.heardFrom ?? user.heardFrom
    const [sandbox, agent, github, emptyProject] = await Promise.all([
      prisma.providerCredential.count({ where: { userId: user.id, kind: 'SANDBOX', status: 'VALID' } }),
      prisma.providerCredential.count({ where: { userId: user.id, kind: 'AGENT', status: 'VALID' } }),
      prisma.gitHubConnection.count({ where: { userId: user.id } }),
      // Started without GitHub: an environment that needs none does instead.
      hasEmptyProject(user.id),
    ])
    const missing = [
      !heardFrom && 'where you heard of Lunal',
      githubConfigured && !github && !emptyProject && 'GitHub',
      !agent && 'a coding agent',
      !sandbox && 'a sandbox provider',
    ].filter(Boolean)
    if (missing.length) throw badRequest('onboarding_incomplete', `Still to do: ${missing.join(', ')}.`)
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      ...(input.heardFrom && { heardFrom: input.heardFrom }),
      ...(input.complete && !user.onboardedAt && { onboardedAt: new Date() }),
    },
  })
  res.json({ data: toMeDto(updated) })
})
