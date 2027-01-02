import { appleSignInConfigured, revokeAppleSignIn } from '../lib/apple.js'
import { clerk } from '../lib/clerk.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { deletePrefix, r2Enabled } from '../lib/r2.js'
import { disconnectGitHub } from './github-service.js'
import { ACTIVE_STATUSES, destroyOnProvider } from './sandbox-service.js'
import { deleteUserWithSlackCleanup } from './slack-install-service.js'
import { deleteSnapshotsOfKey } from './unused-snapshots.js'

const isStatus = (error: unknown, status: number) =>
  typeof error === 'object' && error !== null && 'status' in error && error.status === status

const warn = (what: string) => (error: unknown) => console.warn('[account] couldn’t', what, error instanceof Error ? error.message : error)

/** Times each thing is tried: with the rows go the keys to it, so there's no later. */
const TRIES = 3
const RETRY_MS = 1000

/** Runs a cleanup until it works. Not again for an answer that won't change (a key that's no longer good). */
const insist = async (job: () => Promise<unknown>) => {
  for (let tries = 1; ; tries++) {
    try {
      return await job()
    } catch (error) {
      if (tries >= TRIES || (error instanceof HttpError && error.status < 500 && error.status !== 429)) throw error
      await new Promise((resolve) => setTimeout(resolve, tries * RETRY_MS))
    }
  }
}

/** Accounts being deleted: Clerk says one is gone while it's still taken apart here, and says it again until it's answered. */
const deleting = new Map<string, ReturnType<typeof takeApart>>()

/**
 * Deletes the account and everything it has: its sandboxes and environment
 * snapshots on the providers (with its own keys), its saved work, pictures
 * and student documents in R2, the GitHub grant, its Clerk sign-in, then every row (they cascade).
 * Cleanup on the providers is best effort: a key that no longer works leaves
 * that provider's things behind. `appleCode`, from the iOS app, also ends their
 * Sign in with Apple. Asked again meanwhile, it's the same deletion.
 */
export const deleteUserCompletely = (id: string, appleCode?: string) => {
  const current = deleting.get(id)
  if (current) return current
  const job = takeApart(id, appleCode).finally(() => deleting.delete(id))
  deleting.set(id, job)
  return job
}

const takeApart = async (id: string, appleCode?: string) => {
  const user = await prisma.user.findUnique({ where: { id }, select: { clerkId: true, blocked: true } })
  if (!user) throw new HttpError(404, 'not_found', 'User not found')
  // Nothing new starts while it's taken apart.
  await prisma.user.update({ where: { id }, data: { blocked: true } })

  const [sandboxes, snapshots, keys] = await Promise.all([
    prisma.sandbox.findMany({ where: { userId: id, status: { in: [...ACTIVE_STATUSES] } } }),
    prisma.environmentSnapshot.count({ where: { environment: { userId: id }, externalId: { not: null } } }),
    prisma.providerCredential.findMany({ where: { userId: id, kind: 'SANDBOX' }, select: { id: true } }),
  ])
  await Promise.all([
    appleCode && appleSignInConfigured && revokeAppleSignIn(appleCode).catch(warn('end Sign in with Apple')),
    ...sandboxes.map((sandbox) => insist(() => destroyOnProvider(id, sandbox)).catch(warn(`destroy sandbox ${sandbox.id}`))),
  ])
  // After the sandboxes: a provider may keep a snapshot while one started from it is there.
  await Promise.all(keys.map(({ id }) => deleteSnapshotsOfKey(id, true).catch(warn('delete environment snapshots'))))

  await disconnectGitHub(id).catch(warn('revoke GitHub'))
  if (r2Enabled) {
    await Promise.all(
      [`users/${id}/`, `backgrounds/${id}/`, `students/${id}/`].map((prefix) =>
        insist(() => deletePrefix(prefix)).catch(warn(`delete ${prefix} in R2`)),
      ),
    )
  }

  try {
    await clerk.users.deleteUser(user.clerkId)
  } catch (error) {
    if (!isStatus(error, 404)) {
      // Still theirs, so they can sign in and try again.
      await prisma.user.update({ where: { id }, data: { blocked: user.blocked } })
      throw error
    }
  }
  await deleteUserWithSlackCleanup({ id })
  return { sandboxes: sandboxes.length, snapshots }
}
