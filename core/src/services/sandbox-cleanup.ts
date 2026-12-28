import type { Sandbox, Task } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { getProvider } from '../sandbox/registry.js'
import { getCredential, requireProvider, revealCredentials } from './credential-service.js'
import { ACTIVE_STATUSES, destroyOnProvider, isSandboxBusy, pauseOnProvider, refreshSandbox, SETTING_LIMITS } from './sandbox-service.js'
import { pruneSnapshots, snapshotSandbox, snapshotsEnabled } from './snapshot-service.js'
import { captureTerminals } from './terminal-resume.js'
import { Prisma } from '../generated/prisma/client.js'

/*
 * Sandboxes that pause when idle: notes the ones the provider has paused, so
 * their status doesn't stay RUNNING, and deletes them once they've gone unused
 * longer than their owner's `sandboxDeleteDays`. With R2 configured, a task's
 * work and agent sessions are saved first and come back with its next
 * message; a sandbox whose save fails is kept and tried again next sweep.
 */

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const SWEEP_EVERY_MS = 60 * MINUTE_MS
const PAUSE_CHECK_EVERY_MS = MINUTE_MS

/** Asks the provider about sandboxes marked running that have sat idle past their owner's idle timeout. */
export const markPausedSandboxes = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: {
      pauseWhenIdle: true,
      status: 'RUNNING',
      lastActiveAt: { lt: new Date(Date.now() - SETTING_LIMITS.sandboxIdleMinutes.min * MINUTE_MS) },
    },
    include: { user: { select: { sandboxIdleMinutes: true } } },
    take: 200,
  })

  for (const { user, ...sandbox } of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - user.sandboxIdleMinutes * MINUTE_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    try {
      // Nobody to ask, and it would be logged every minute until the machine is back.
      if (await outOfReach(sandbox)) continue
      // Stores whatever the provider says: STOPPED, still RUNNING, or gone.
      await refreshSandbox(sandbox.userId, sandbox.id)
    } catch (error) {
      console.warn('[sandbox] state check failed for', sandbox.id, reason(error))
    }
  }
}

/** On the user's own machine, and it's off: its work can't be saved, and deleting it would lose it once it's back. */
const outOfReach = async (sandbox: Sandbox) => {
  const online = getProvider(sandbox.provider)?.online
  return !!online && !online(revealCredentials(await getCredential(sandbox.userId, sandbox.credentialId)))
}

const reason = (error: unknown) => (error instanceof HttpError ? error.message : error)

/**
 * Saves the task's work (where R2 is set up) and deletes the sandbox. Throws
 * when the save fails, keeping the sandbox. Not deleted when a run started
 * meanwhile.
 */
const saveAndDelete = async (sandbox: Sandbox, task: Task | null) => {
  // What its terminals were doing, to open them again with the work.
  const terminals = snapshotsEnabled && task && sandbox.repoPath ? await captureTerminals(sandbox.id) : null
  const snapshotId = snapshotsEnabled && task && sandbox.repoPath ? await snapshotSandbox(sandbox.userId, task, sandbox) : null
  // Used while it saved (a file saved in the editor, a terminal): that would be lost, so it stays.
  if (isSandboxBusy(sandbox.id)) return { deleted: false, saved: false }

  // Claim it only if no run started meanwhile; record the save in the same step.
  const claimed = await prisma.$transaction(async (tx) => {
    const { count } = await tx.sandbox.updateMany({
      where: { id: sandbox.id, status: { in: [...ACTIVE_STATUSES] }, tasks: { none: { status: 'RUNNING' } } },
      data: { status: 'TERMINATED', terminatedAt: new Date() },
    })
    if (count && task && snapshotId) {
      await tx.task.update({ where: { id: task.id }, data: { snapshotId, savedTerminals: terminals ?? Prisma.DbNull } })
    }
    return count > 0
  })
  if (!claimed) return { deleted: false, saved: false }

  // Already marked terminated: a failure here leaves a paused VM on the provider, nothing more.
  await destroyOnProvider(sandbox.userId, sandbox).catch((error: unknown) =>
    console.warn('[sandbox] provider delete failed for', sandbox.id, reason(error)),
  )
  if (task && snapshotId) await pruneSnapshots(sandbox.userId, task.id).catch(() => {})
  return { deleted: true, saved: snapshotId !== null }
}

/**
 * Task sandboxes that don't pause on their own, idle past their owner's idle
 * time: paused by Lunal where the provider can (memory and all), or else
 * their work saved and the sandbox removed, as if it had gone unused; the
 * next message brings it back either way. Without R2 there's nothing to save
 * to, so those run until the provider's own timer ends them.
 */
export const retireIdleSandboxes = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: {
      pauseWhenIdle: false,
      status: 'RUNNING',
      lastActiveAt: { lt: new Date(Date.now() - SETTING_LIMITS.sandboxIdleMinutes.min * MINUTE_MS) },
      tasks: { some: {}, none: { status: 'RUNNING' } },
    },
    include: { user: { select: { sandboxIdleMinutes: true } } },
    take: 100,
  })
  for (const { user, ...sandbox } of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - user.sandboxIdleMinutes * MINUTE_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    const provider = requireProvider(sandbox.provider)
    try {
      if (provider.pause) {
        await pauseOnProvider(sandbox.userId, sandbox)
        continue
      }
      if (!snapshotsEnabled || !sandbox.repoPath) continue
      const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
      await saveAndDelete(sandbox, task)
    } catch (error) {
      console.warn('[sandbox] idle pause failed, keeping', sandbox.id, reason(error))
      // Trying woke it; that isn't use, so the next pass tries again.
      await prisma.sandbox.update({ where: { id: sandbox.id }, data: { lastActiveAt: sandbox.lastActiveAt } }).catch(() => {})
    }
  }
}

/** How long before a fixed lifetime ends an idle sandbox is saved and retired. */
const EXPIRY_SAVE_IDLE_MS = 20 * MINUTE_MS
/** How long before it ends a busy one is saved anyway (and left running). */
const EXPIRY_SAVE_BUSY_MS = 5 * MINUTE_MS
/** Used this recently (an editor, a terminal), a sandbox counts as busy. */
const RECENT_USE_MS = 3 * MINUTE_MS
/** Busy sandboxes already saved this way: once each. */
const savedBeforeExpiry = new Set<string>()

/**
 * Task sandboxes with a fixed lifetime (Modal's): the provider ends them at
 * `expiresAt` however busy they are, so their work is saved first. Idle in
 * the last 20 minutes, one is saved and retired, as if it had gone unused;
 * still busy 5 minutes before the end, it's saved and left to finish what
 * it can. Either way the next message starts a new sandbox with the work
 * (and the agent's sessions) restored.
 */
export const saveExpiringSandboxes = async () => {
  if (!snapshotsEnabled) return
  const now = Date.now()
  const candidates = await prisma.sandbox.findMany({
    where: {
      status: 'RUNNING',
      expiresAt: { gt: new Date(now), lt: new Date(now + EXPIRY_SAVE_IDLE_MS) },
      repoPath: { not: null },
      tasks: { some: {} },
    },
    take: 100,
  })
  for (const sandbox of candidates) {
    const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
    const left = sandbox.expiresAt!.getTime() - Date.now()
    const busy = task?.status === 'RUNNING' || isSandboxBusy(sandbox.id) || Date.now() - sandbox.lastActiveAt.getTime() < RECENT_USE_MS
    try {
      if (!busy) {
        await saveAndDelete(sandbox, task)
        continue
      }
      if (left > EXPIRY_SAVE_BUSY_MS || !task || savedBeforeExpiry.has(sandbox.id)) continue
      savedBeforeExpiry.add(sandbox.id)
      const terminals = await captureTerminals(sandbox.id)
      const snapshotId = await snapshotSandbox(sandbox.userId, task, sandbox)
      // Restored into the next sandbox, once this one has ended.
      await prisma.task.update({ where: { id: task.id }, data: { snapshotId, savedTerminals: terminals ?? Prisma.DbNull } })
      await pruneSnapshots(sandbox.userId, task.id).catch(() => {})
      console.log('[sandbox] saved before its lifetime ends', sandbox.id)
    } catch (error) {
      savedBeforeExpiry.delete(sandbox.id)
      console.warn('[sandbox] save before expiry failed', sandbox.id, reason(error))
    }
  }
  // Ended ones needn't be remembered.
  for (const id of savedBeforeExpiry) if (!candidates.some((sandbox) => sandbox.id === id)) savedBeforeExpiry.delete(id)
}

export const deleteStaleSandboxes = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: {
      // Ones that pause on their own, and ones Lunal paused.
      OR: [{ pauseWhenIdle: true }, { status: 'STOPPED' }],
      status: { in: [...ACTIVE_STATUSES] },
      lastActiveAt: { lt: new Date(Date.now() - SETTING_LIMITS.sandboxDeleteDays.min * DAY_MS) },
      tasks: { none: { status: 'RUNNING' } },
    },
    include: { user: { select: { sandboxDeleteDays: true } } },
    take: 200,
  })

  let deleted = 0
  for (const { user, ...sandbox } of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - user.sandboxDeleteDays * DAY_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
    try {
      if (await outOfReach(sandbox)) continue
      // Used since, or its machine just came back, which starts its unused time again (machine-gateway.ts).
      const now = await prisma.sandbox.findUnique({ where: { id: sandbox.id }, select: { lastActiveAt: true } })
      if (now?.lastActiveAt.getTime() !== sandbox.lastActiveAt.getTime()) continue
      if ((await saveAndDelete(sandbox, task)).deleted) deleted++
    } catch (error) {
      console.warn('[sandbox] save failed, keeping', sandbox.id, reason(error))
      // Saving woke it; that isn't use, so the next sweep tries again.
      await prisma.sandbox.update({ where: { id: sandbox.id }, data: { lastActiveAt: sandbox.lastActiveAt } })
    }
  }
  if (deleted) console.log(`[sandbox] deleted ${deleted} unused sandbox(es)`)
}

/** Runs `job` now and then every `everyMs`, never two at once. */
const every = (name: string, everyMs: number, job: () => Promise<void>) => {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      await job()
    } catch (error) {
      console.error(`[sandbox] ${name} failed`, error)
    } finally {
      running = false
    }
  }
  void run()
  return setInterval(() => void run(), everyMs).unref()
}

/** Checks for paused, idle and soon-to-end sandboxes every minute, and deletes unused ones hourly. */
export const startSandboxSweeper = () => {
  every('pause check', PAUSE_CHECK_EVERY_MS, markPausedSandboxes)
  every('idle pass', PAUSE_CHECK_EVERY_MS, retireIdleSandboxes)
  every('expiry pass', PAUSE_CHECK_EVERY_MS, saveExpiringSandboxes)
  every('sweep', SWEEP_EVERY_MS, deleteStaleSandboxes)
}
