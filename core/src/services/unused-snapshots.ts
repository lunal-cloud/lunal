import type { Prisma, ProviderCredential } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { ProviderError } from '../sandbox/types.js'
import { deleteProviderSnapshot } from './sandbox-service.js'

/*
 * Saved machines (environment-snapshots.ts) nothing uses any more, still to be
 * deleted from their owner's provider account. Nobody else knows they can go,
 * so each is noted in the same step that lets go of it, and only forgotten
 * once it's deleted: a provider may refuse for days, while a sandbox started
 * from it exists. Every try that fails puts the next one off further.
 */

const MINUTE_MS = 60_000
/** How long until the next try: as long as it's been waiting already, between these. */
const MIN_WAIT_MS = MINUTE_MS
const MAX_WAIT_MS = 6 * 60 * MINUTE_MS
/** Tried per sweep, the longest due first. */
const SWEEP_BATCH = 50
/** A provider that doesn't answer mustn't hold up the rest. */
const TRY_TIMEOUT_MS = 30_000
/** When a key is deleted: how long its sandboxes get to end, and how often that's checked. */
const KEY_WAIT_MS = 30_000
const KEY_RETRY_MS = 2_000

/** Notes snapshots as unused: in the transaction that takes them off their rows. */
export const noteUnusedSnapshots = (tx: Prisma.TransactionClient, snapshots: { credentialId: string; externalId: string | null }[]) =>
  tx.unusedSnapshot.createMany({
    data: snapshots.flatMap(({ credentialId, externalId }) => (externalId ? [{ credentialId, externalId }] : [])),
    skipDuplicates: true,
  })

/** Deletes the rows of saved machines, their snapshots noted as unused. */
export const deleteMachineRows = async (tx: Prisma.TransactionClient, where: Prisma.EnvironmentSnapshotWhereInput) => {
  // Written to, not just read: a build finishing now waits for this, then finds its row gone.
  const rows = await tx.environmentSnapshot.updateManyAndReturn({
    where,
    data: { builtAt: null },
    select: { credentialId: true, externalId: true },
  })
  await noteUnusedSnapshots(tx, rows)
  await tx.environmentSnapshot.deleteMany({ where })
  return rows
}

const deleteInTime = (credential: ProviderCredential, externalId: string) =>
  Promise.race([
    deleteProviderSnapshot(credential, externalId),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new ProviderError('timeout', 'No answer in time.', credential.provider)), TRY_TIMEOUT_MS).unref(),
    ),
  ])

/**
 * Tries to delete noted snapshots, and forgets the ones that are gone. Whether
 * any is left that could go with another try soon: not with a key the provider
 * rejects, or a provider Lunal no longer offers.
 */
export const deleteUnusedSnapshots = async (
  where: Prisma.UnusedSnapshotWhereInput,
  { take, until = Infinity }: { take?: number; until?: number } = {},
) => {
  const rows = await prisma.unusedSnapshot.findMany({ where, include: { credential: true }, orderBy: { tryAt: 'asc' }, take })
  let left = false
  for (const { id, credential, externalId, createdAt, tryAt } of rows) {
    const now = Date.now()
    if (now > until) return true
    const wait = Math.min(Math.max(now - createdAt.getTime(), MIN_WAIT_MS), MAX_WAIT_MS)
    const { count } = await prisma.unusedSnapshot.updateMany({ where: { id, tryAt }, data: { tryAt: new Date(now + wait) } })
    if (!count) {
      // Another server is at it.
      left = true
      continue
    }
    try {
      const used = await prisma.environmentSnapshot.count({ where: { credentialId: credential.id, externalId } })
      if (!used) await deleteInTime(credential, externalId)
      await prisma.unusedSnapshot.deleteMany({ where: { id } })
    } catch (error) {
      if (error instanceof ProviderError && error.kind !== 'auth') left = true
      console.warn('[environment] unused snapshot not deleted yet', externalId, error instanceof Error ? error.message : error)
    }
  }
  return left
}

/** Tries the ones that are due again. Those of a key that's rejected wait until it's replaced. */
export const sweepUnusedSnapshots = async () => {
  await deleteUnusedSnapshots({ tryAt: { lte: new Date() }, credential: { status: 'VALID' } }, { take: SWEEP_BATCH })
}

/**
 * Deletes every snapshot Lunal made with a key, before the key itself goes:
 * nothing could after. Call it once the key's sandboxes are destroyed. With
 * `ending` some just were: the provider may still be at it, so it's tried for a
 * little while instead of once. What's refused even then stays in the account.
 */
export const deleteSnapshotsOfKey = async (credentialId: string, ending: boolean) => {
  await prisma.$transaction((tx) => deleteMachineRows(tx, { credentialId }))
  const until = Date.now() + KEY_WAIT_MS
  while ((await deleteUnusedSnapshots({ credentialId }, { until })) && ending && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, KEY_RETRY_MS))
  }
}
