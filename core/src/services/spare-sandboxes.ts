import { prisma } from '../lib/prisma.js'
import { ACTIVE_STATUSES, destroySandbox } from './sandbox-service.js'

/*
 * Sandboxes Lunal makes for no task: ones an environment's setup is saved from
 * (environment-snapshots.ts), and ones got ready while a task is still being
 * typed (warm-sandboxes.ts). They run on their owner's own provider account,
 * so none may outlive its use: each is held here while this process needs it,
 * and a sweep destroys any other (what a restart left behind).
 *
 * They also give way: when a task's sandbox can't be made, they're let go in
 * case the account was at its limit because of them.
 */

interface Spare {
  userId: string
  credentialId: string
  /** Destroys it and stops what it's for. Without: a task is taking it, so it isn't given up. */
  release?: () => Promise<unknown>
}

const spares = new Map<string, Spare>()

export const holdSpare = (sandboxId: string, spare: Spare) => void spares.set(sandboxId, spare)
export const dropSpare = (sandboxId: string) => void spares.delete(sandboxId)

/** Destroys the user's spare sandboxes on a key. Whether there were any. */
export const releaseSpares = async (userId: string, credentialId: string) => {
  const mine = [...spares.values()].filter((spare) => spare.userId === userId && spare.credentialId === credentialId && spare.release)
  await Promise.all(mine.map((spare) => spare.release!().catch(() => {})))
  return mine.length > 0
}

/** One just made may not be held yet by the time the sweep looks. */
const SWEEP_AFTER_MS = 2 * 60_000

/** Destroys spare sandboxes nothing holds any more. */
export const sweepSpares = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: { purpose: { not: null }, status: { in: [...ACTIVE_STATUSES] }, createdAt: { lt: new Date(Date.now() - SWEEP_AFTER_MS) } },
    select: { id: true, userId: true },
    take: 100,
  })
  for (const { id, userId } of candidates) {
    if (spares.has(id)) continue
    await destroySandbox(userId, id).catch((error: unknown) =>
      console.warn('[sandbox] spare not destroyed', id, error instanceof Error ? error.message : error),
    )
  }
}
