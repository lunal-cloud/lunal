import type { Sandbox, Task } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { requireProvider } from './credential-service.js'
import { sandboxRepos } from './repo-service.js'
import { ACTIVE_STATUSES, destroyOnProvider, isSandboxBusy, pauseOnProvider, refreshSandbox, SETTING_LIMITS } from './sandbox-service.js'
import { discardSnapshot, pruneSnapshots, snapshotSandbox, snapshotsEnabled } from './snapshot-service.js'
import { sweepSpares } from './spare-sandboxes.js'
import { captureTerminals } from './terminal-resume.js'
import { Prisma } from '../generated/prisma/client.js'

/*
 * Sandboxes that pause when idle: notes the ones the provider has paused, so
 * their status doesn't stay RUNNING, and deletes them once they've gone unused
 * longer than their owner's `sandboxDeleteDays`. With R2 configured, a task's
 * work and agent sessions are saved first and come back with its next
 * message; a sandbox whose save fails is kept and tried again next sweep.
 * Without R2, one with an empty project is kept: the project is nowhere else.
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
    select: { id: true, userId: true, lastActiveAt: true, user: { select: { sandboxIdleMinutes: true } } },
    take: 200,
  })

  for (const sandbox of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - sandbox.user.sandboxIdleMinutes * MINUTE_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    // Stores whatever the provider says: STOPPED, still RUNNING, or gone.
    await refreshSandbox(sandbox.userId, sandbox.id).catch((error: unknown) =>
      console.warn('[sandbox] state check failed for', sandbox.id, reason(error)),
    )
  }
}

const reason = (error: unknown) => (error instanceof HttpError ? error.message : error)

/** Snapshot jobs per sandbox, so two sweeps can't snapshot the same one at once. */
const snapshotLocks = new Map<string, Promise<unknown>>()
const withSnapshotLock = async <T>(id: string, job: () => Promise<T>): Promise<T> => {
  const previous = snapshotLocks.get(id) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(job)
  snapshotLocks.set(id, current)
  try {
    return await current
  } finally {
    if (snapshotLocks.get(id) === current) snapshotLocks.delete(id)
  }
}

/**
 * Saves the task's work (where R2 is set up) and deletes the sandbox. Throws
 * when the save fails, keeping the sandbox. Not deleted when a run started or
 * the sandbox was used while it was being saved.
 */
const saveAndDelete = (sandbox: Sandbox, task: Task | null) => withSnapshotLock(sandbox.id, () => saveAndDeleteLocked(sandbox, task))

const saveAndDeleteLocked = async (sandbox: Sandbox, task: Task | null) => {
  // Cheap in-memory checks first: don't snapshot a sandbox a call is using or that
  // has been used since the sweep began.
  if (isSandboxBusy(sandbox.id)) return { deleted: false, saved: false }
  const fresh = await prisma.sandbox.findUnique({ where: { id: sandbox.id }, select: { lastActiveAt: true } })
  if (!fresh || fresh.lastActiveAt.getTime() !== sandbox.lastActiveAt.getTime()) return { deleted: false, saved: false }
  if (await prisma.task.count({ where: { sandboxId: sandbox.id, status: 'RUNNING' } })) return { deleted: false, saved: false }

  const wasStopped = sandbox.status === 'STOPPED'
  // What its terminals were doing, to open them again with the work.
  let terminals: Prisma.InputJsonValue | null = null
  let snapshotId: string | null = null
  try {
    terminals = snapshotsEnabled && task && sandbox.repoPath ? await captureTerminals(sandbox.id) : null
    snapshotId = snapshotsEnabled && task && sandbox.repoPath ? await snapshotSandbox(sandbox.userId, task, sandbox) : null
  } finally {
    // Snapshotting a paused sandbox resumes it; leave the row RUNNING so the next
    // idle sweep pauses it again (otherwise it would run forever marked STOPPED).
    if (wasStopped) {
      await prisma.sandbox
        .updateMany({ where: { id: sandbox.id, userId: sandbox.userId, status: 'STOPPED' }, data: { status: 'RUNNING' } })
        .catch(() => {})
    }
  }
  // Used while it saved (a file saved in the editor, a terminal): that would be lost, so it stays.
  if (isSandboxBusy(sandbox.id)) {
    // The sandbox stays, so the snapshot nobody recorded must not be left behind.
    if (snapshotId && task) await discardSnapshot(sandbox.userId, task.id, snapshotId).catch(() => {})
    return { deleted: false, saved: false }
  }

  // Claim it only if no run started and nothing used it (lastActiveAt is bumped by
  // real file saves, terminal input and runs) while the snapshot was being taken.
  const claimed = await prisma.$transaction(async (tx) => {
    // A call that started after the check above may not have bumped lastActiveAt yet.
    if (isSandboxBusy(sandbox.id)) return false
    const { count } = await tx.sandbox.updateMany({
      where: {
        id: sandbox.id,
        lastActiveAt: sandbox.lastActiveAt,
        status: { in: [...ACTIVE_STATUSES] },
        tasks: { none: { status: 'RUNNING' } },
      },
      data: { status: 'TERMINATED', terminatedAt: new Date() },
    })
    if (count && task && snapshotId) {
      await tx.task.update({ where: { id: task.id }, data: { snapshotId, savedTerminals: terminals ?? Prisma.DbNull } })
    }
    return count > 0
  })
  if (!claimed) {
    // The sandbox stays, so the snapshot nobody recorded must not be left behind.
    if (snapshotId && task) await discardSnapshot(sandbox.userId, task.id, snapshotId).catch(() => {})
    return { deleted: false, saved: false }
  }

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
    try {
      // Re-check right before pausing: the list was read at the start of the sweep.
      if (isSandboxBusy(sandbox.id)) continue
      const fresh = await prisma.sandbox.findUnique({
        where: { id: sandbox.id },
        select: { lastActiveAt: true, status: true },
      })
      if (!fresh || fresh.status !== 'RUNNING' || fresh.lastActiveAt.getTime() !== sandbox.lastActiveAt.getTime()) continue
      if (await prisma.task.count({ where: { sandboxId: sandbox.id, status: 'RUNNING' } })) continue
      const provider = requireProvider(sandbox.provider)
      if (provider.pause) {
        await pauseOnProvider(sandbox.userId, sandbox)
        continue
      }
      if (!snapshotsEnabled || !sandbox.repoPath) continue
      const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
      await saveAndDelete(sandbox, task)
    } catch (error) {
      console.warn('[sandbox] idle pause failed, keeping', sandbox.id, reason(error))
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
      // Re-check before snapshotting the live repo: it may have ended meanwhile.
      const currentSandbox = await prisma.sandbox.findUnique({ where: { id: sandbox.id }, select: { status: true } })
      if (!currentSandbox || currentSandbox.status !== 'RUNNING') continue
      savedBeforeExpiry.add(sandbox.id)
      await withSnapshotLock(sandbox.id, async () => {
        const terminals = await captureTerminals(sandbox.id)
        const snapshotId = await snapshotSandbox(sandbox.userId, task, sandbox)
        // Restored into the next sandbox, once this one has ended.
        await prisma.task.update({ where: { id: task.id }, data: { snapshotId, savedTerminals: terminals ?? Prisma.DbNull } })
        await pruneSnapshots(sandbox.userId, task.id).catch(() => {})
      })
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
    if (!snapshotsEnabled && sandboxRepos(sandbox).some((repo) => repo.local)) continue
    const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
    try {
      if ((await saveAndDelete(sandbox, task)).deleted) deleted++
    } catch (error) {
      console.warn('[sandbox] save failed, keeping', sandbox.id, reason(error))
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
  every('spares', PAUSE_CHECK_EVERY_MS, sweepSpares)
  every('sweep', SWEEP_EVERY_MS, deleteStaleSandboxes)
}
