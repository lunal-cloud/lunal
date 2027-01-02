import type { User as ClerkUser } from '@clerk/express'
import { clerk } from '../lib/clerk.js'
import { prisma } from '../lib/prisma.js'
import { deleteUserCompletely } from './account-service.js'
import type { User } from '../generated/prisma/client.js'

const isStatus = (error: unknown, status: number) =>
  typeof error === 'object' && error !== null && 'status' in error && error.status === status

const isUniqueViolation = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002'

const toUserData = (clerkUser: ClerkUser) => {
  const primary = clerkUser.emailAddresses.find((address) => address.id === clerkUser.primaryEmailAddressId)
  if (!primary) throw new Error(`Clerk user ${clerkUser.id} has no primary email`)

  return {
    email: primary.emailAddress.toLowerCase(),
    emailVerified: primary.verification?.status === 'verified',
    firstName: clerkUser.firstName,
    lastName: clerkUser.lastName,
    imageUrl: clerkUser.imageUrl || null,
    blocked: clerkUser.banned || clerkUser.locked,
    clerkUpdatedAt: new Date(clerkUser.updatedAt),
  }
}

/**
 * Write the given Clerk user into the local mirror. Writes carrying an older
 * Clerk `updatedAt` than what is stored are dropped, so concurrent syncs
 * (webhook + just-in-time provisioning) can't roll a user back.
 */
const upsertFromClerk = async (clerkUser: ClerkUser, retried = false): Promise<User> => {
  const data = toUserData(clerkUser)

  const existing = await prisma.user.findUnique({ where: { clerkId: clerkUser.id } })

  if (!existing) {
    try {
      return await prisma.user.create({ data: { clerkId: clerkUser.id, ...data } })
    } catch (error) {
      // Another request created it first; fall through to the update path.
      if (isUniqueViolation(error) && !retried) return upsertFromClerk(clerkUser, true)
      throw error
    }
  }

  await prisma.user.updateMany({
    where: { clerkId: clerkUser.id, clerkUpdatedAt: { lt: data.clerkUpdatedAt } },
    data,
  })

  return prisma.user.findUniqueOrThrow({ where: { clerkId: clerkUser.id } })
}

/**
 * Pull the current state of a user from Clerk (the identity source of truth)
 * and mirror it locally. Never trusts a webhook payload or token claims for
 * profile data. Returns null, and removes the local row, if the user no longer
 * exists in Clerk.
 */
export const syncUserFromClerk = async (clerkId: string): Promise<User | null> => {
  let clerkUser: ClerkUser
  try {
    clerkUser = await clerk.users.getUser(clerkId)
  } catch (error) {
    if (isStatus(error, 404)) {
      await deleteUserByClerkId(clerkId)
      return null
    }
    throw error
  }
  return upsertFromClerk(clerkUser)
}

/** Their sign-in is gone from Clerk: everything else of theirs goes too, as when they delete the account here. */
export const deleteUserByClerkId = async (clerkId: string) => {
  const user = await prisma.user.findUnique({ where: { clerkId }, select: { id: true } })
  if (user) await deleteUserCompletely(user.id)
}

export const getOrProvisionUser = async (clerkId: string): Promise<User | null> => {
  const user = await prisma.user.findUnique({ where: { clerkId } })
  return user ?? syncUserFromClerk(clerkId)
}

/** Location reads in flight, by user, and how often one is read again. */
const locationReads = new Set<string>()
const LOCATION_FRESH_MS = 24 * 60 * 60_000

/**
 * Notes where a user is signing in from (country and city, as Clerk resolves
 * them from the session's IP), about once a day, in the background. For the
 * admin dashboard. Never throws.
 */
export const refreshLocation = (user: User, sessionId: string | null | undefined) => {
  if (!sessionId || locationReads.has(user.id)) return
  if (user.locationAt && Date.now() - user.locationAt.getTime() < LOCATION_FRESH_MS) return
  locationReads.add(user.id)
  void (async () => {
    const activity = (await clerk.sessions.getSession(sessionId)).latestActivity
    await prisma.user.update({
      where: { id: user.id },
      data: { country: activity?.country || user.country, city: activity?.city || user.city, locationAt: new Date() },
    })
  })()
    .catch(() => {})
    .finally(() => locationReads.delete(user.id))
}
