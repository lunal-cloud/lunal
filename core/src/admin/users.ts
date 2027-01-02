import { clerk } from '../lib/clerk.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { disconnectGitHub } from '../services/github-service.js'
import { endUserAccess } from '../services/user-access.js'

/**
 * What the admin dashboard can change on an account: its plan (the Self-host
 * license), role, sign-in (block), onboarding and GitHub link. Deleting it is
 * in services/account-service.ts.
 */

const findUser = async (id: string) => {
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, clerkId: true, selfHostLicensedAt: true } })
  if (!user) throw new HttpError(404, 'not_found', 'User not found')
  return user
}

export interface UserChange {
  /**
   * Give the Self-host license (as if bought), or take it away. Neither charges nor refunds.
   * One bought through Tiun comes back when they next open the app, until it's refunded in Tiun.
   */
  license?: boolean
  role?: 'USER' | 'ADMIN'
  /** Block (ban in Clerk: signed out, can't sign in or use the API, and what they have running is cut off) or unblock. */
  blocked?: boolean
  /** Shows onboarding again, from where they left it. */
  resetOnboarding?: boolean
}

export const changeUser = async (id: string, change: UserChange) => {
  const user = await findUser(id)
  if (change.blocked !== undefined) {
    // Clerk owns sign-in; the local flag blocks the API at once, before its webhook arrives.
    await (change.blocked ? clerk.users.banUser(user.clerkId) : clerk.users.unbanUser(user.clerkId))
  }
  // A grant leaves an existing license (paid or manual) alone; a user with no license
  // gets one not tied to any order, so a later refund of an old order can't revoke it.
  const license =
    change.license === undefined
      ? undefined
      : change.license
        ? user.selfHostLicensedAt
          ? undefined
          : { selfHostLicensedAt: new Date(), selfHostOrderId: null }
        : { selfHostLicensedAt: null, selfHostOrderId: null, tiunUserId: null, appleTransactionId: null, googlePurchaseToken: null }
  const data = {
    ...license,
    ...(change.role && { role: change.role }),
    ...(change.blocked !== undefined && { blocked: change.blocked }),
    ...(change.resetOnboarding && { onboardedAt: null, heardFrom: null }),
  }
  if (Object.keys(data).length) await prisma.user.update({ where: { id }, data })
  if (change.blocked) await endUserAccess(id)
}

export const disconnectUserGitHub = async (id: string) => {
  await findUser(id)
  await disconnectGitHub(id)
}
