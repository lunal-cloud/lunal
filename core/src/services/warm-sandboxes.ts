import type { Environment, Sandbox } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { installAgentAhead } from './agent-run-service.js'
import { ensureDaemon } from './daemon-service.js'
import type { RepoRef } from './github-service.js'
import { ensureGitLogin } from './git-login.js'
import { historyUnderWay, prepareRepos, startWorkBranch } from './repo-service.js'
import { destroySandbox } from './sandbox-service.js'
import { forgetScripts, runEnvironmentScripts, scriptsUnderWay, startEnvironmentScripts } from './script-service.js'
import { cloneWork, startSandbox, writeEnvFiles } from './start-sandbox.js'
import { dropSpare, holdSpare } from './spare-sandboxes.js'

/*
 * A sandbox got ready while a new task is still being typed: made, connected,
 * its repos cloned and its environment's scripts started, so that by the time
 * the message is sent little is left to wait for. The task that's then started
 * with the same picks takes it, however far it is.
 *
 * It runs on the user's own provider account before they've asked for
 * anything, so: one at a time each, only while they type (it goes a few
 * minutes after they stop, or as soon as they pick something else), only so
 * many an hour, only Linux (a Mac is billed by the day), and not at all once
 * they turn it off. It never fails a task: one it can't be used for starts as
 * it would without.
 */

const MINUTE_MS = 60_000
/** Kept this long after the last sign of typing. */
const IDLE_MS = 5 * MINUTE_MS
/** And no longer than this in all, however slowly they type. */
const MAX_AGE_MS = 30 * MINUTE_MS
const MAX_STARTS_PER_HOUR = 10
/** Picks it failed for aren't tried again for this long: a try costs a sandbox. */
const RETRY_MS = 10 * MINUTE_MS
/** Clones this recent are taken as they are; older ones get the latest commits first. */
const FRESH_MS = MINUTE_MS

type Phase = (phase: string) => Promise<unknown>

/** What a task's sandbox is made from: the same picks give the same one. */
export interface WarmPicks {
  credentialId: string
  size: string | null
  os: string | null
  environment: Environment
  repos: RepoRef[]
}

interface Warm {
  key: string
  /** Its sandbox. Another one, when the first way of making it didn't work. */
  id: string | null
  /** Ends when it's cloned, with its scripts started. */
  work: Promise<Sandbox>
  clonedAt: number
  startedAt: number
  /** What it's doing, and the task that waits for it. */
  phase: string
  tell?: Phase
  timer?: NodeJS.Timeout
  /** Given up: nothing more is made for it. */
  over: boolean
}

/** The one each user has. */
const warm = new Map<string, Warm>()
const starts = new Map<string, number[]>()
const failures = new Map<string, number>()

const keyOf = ({ credentialId, size, os, environment, repos }: WarmPicks) =>
  JSON.stringify([
    credentialId,
    size ?? '',
    os && os !== 'linux' ? os : '',
    environment.id,
    environment.updatedAt.getTime(),
    repos.map((repo) => [repo.fullName, repo.baseBranch ?? '']),
  ])

const release = async (userId: string, one: Warm) => {
  one.over = true
  clearTimeout(one.timer)
  if (warm.get(userId) === one) warm.delete(userId)
  const { id } = one
  if (!id) return
  await destroySandbox(userId, id).catch((error: unknown) => {
    // Never made: nothing to destroy.
    if (error instanceof HttpError && error.status === 404) return
    console.warn('[warm] left for the sweep', id, error instanceof Error ? error.message : error)
  })
  dropSpare(id)
}

const keepFor = (userId: string, one: Warm) => {
  clearTimeout(one.timer)
  const ms = Math.min(IDLE_MS, one.startedAt + MAX_AGE_MS - Date.now())
  one.timer = setTimeout(() => void release(userId, one), Math.max(ms, 0))
  one.timer.unref()
}

const prepare = async (userId: string, one: Warm, picks: WarmPicks, agentCredentialId: string) => {
  const { environment, repos, ...machine } = picks
  const say: Phase = async (phase) => {
    one.phase = phase
    await one.tell?.(phase)
  }
  const sandbox = await startSandbox(userId, {
    ...machine,
    environment,
    repos,
    purpose: 'warm',
    onId: (id) => {
      if (one.over) throw new Error('given up')
      if (one.id) dropSpare(one.id)
      one.id = id
      hold(userId, one, machine.credentialId)
    },
  })
  // Given up before it was there to be destroyed.
  if (one.over) {
    await release(userId, one)
    throw new Error('given up')
  }
  await say('Connecting to the sandbox')
  await ensureDaemon(userId, sandbox.id)
  void installAgentAhead(userId, sandbox, agentCredentialId)
  // On the base branch: the task's own is named from its message, which isn't there yet.
  const [cloned] = await Promise.all([cloneWork(userId, sandbox, repos, say, { onBase: true }), ensureGitLogin(userId, sandbox)])
  one.clonedAt = Date.now()
  await writeEnvFiles(userId, cloned, environment)
  if (environment.startDuringSetup) await startEnvironmentScripts(userId, cloned, environment)
  // Under way once this is called. A failure is told by the task, which runs them again.
  else void runEnvironmentScripts(userId, cloned, environment, say).catch(() => {})
  return cloned
}

/** Holds its sandbox. One a task waits for (`tell`) isn't given up for another. */
const hold = (userId: string, one: Warm, credentialId: string) =>
  holdSpare(one.id!, { userId, credentialId, release: one.tell ? undefined : () => release(userId, one) })

/** Someone is typing a task with these picks: gets a sandbox ready for it, or keeps the one there is. Whether there is one. */
export const warmUp = (userId: string, picks: WarmPicks, agentCredentialId: string) => {
  if (picks.os && picks.os !== 'linux') return false
  const key = keyOf(picks)
  const current = warm.get(userId)
  if (current?.key === key) {
    keepFor(userId, current)
    return true
  }
  if (current) void release(userId, current)

  const now = Date.now()
  for (const [failed, at] of failures) if (now - at > RETRY_MS) failures.delete(failed)
  if (failures.has(`${userId}:${key}`)) return false
  const recent = (starts.get(userId) ?? []).filter((at) => now - at < 60 * MINUTE_MS)
  if (recent.length >= MAX_STARTS_PER_HOUR) return false
  starts.set(userId, [...recent, now])

  const one: Warm = {
    key,
    id: null,
    work: Promise.resolve(null as never),
    clonedAt: 0,
    startedAt: now,
    phase: 'Starting sandbox',
    over: false,
  }
  warm.set(userId, one)
  keepFor(userId, one)
  one.work = prepare(userId, one, picks, agentCredentialId)
  one.work.catch((error: unknown) => {
    // Given up by us: no failure.
    if (one.over) return
    failures.set(`${userId}:${key}`, Date.now())
    console.warn('[warm] not ready', userId, error instanceof Error ? error.message : error)
    void release(userId, one)
  })
  return true
}

/**
 * The warm sandbox for a task with these picks, now the task's own: waited for
 * if it isn't ready yet, on the latest commits, and on a branch of the task's
 * where it gets one (`firstMessage`). Null when there's none, or it's no good.
 */
export const takeWarm = async (
  userId: string,
  taskId: string,
  picks: WarmPicks,
  phase: Phase,
  firstMessage?: string,
): Promise<Sandbox | null> => {
  const one = warm.get(userId)
  if (!one || one.key !== keyOf(picks)) return null
  // Out of the map and the timer's reach: it's this task's from here.
  warm.delete(userId)
  clearTimeout(one.timer)
  one.tell = phase
  if (one.id) hold(userId, one, picks.credentialId)
  try {
    await phase(one.phase)
    const sandbox = await one.work
    // It may have been a while: still there?
    await ensureDaemon(userId, sandbox.id)
    await catchUp(userId, one, sandbox, picks, firstMessage)
    const [taken] = await prisma.$transaction([
      prisma.sandbox.update({ where: { id: sandbox.id }, data: { purpose: null } }),
      prisma.task.update({ where: { id: taskId }, data: { sandboxId: sandbox.id } }),
    ])
    dropSpare(sandbox.id)
    return taken
  } catch (error) {
    console.warn('[warm] not used', taskId, error instanceof Error ? error.message : error)
    await release(userId, one)
    return null
  }
}

/** Brings its clones to the latest commits, unless they just were, and starts the task's branch. */
const catchUp = async (userId: string, one: Warm, sandbox: Sandbox, { repos }: WarmPicks, firstMessage?: string) => {
  if (!repos.length) return
  // Files aren't changed under its scripts, and git can't fetch while the history still comes.
  if (Date.now() - one.clonedAt < FRESH_MS || scriptsUnderWay(sandbox.id) || historyUnderWay(sandbox.id)) {
    if (firstMessage !== undefined) await startWorkBranch(userId, sandbox, firstMessage)
    return
  }
  let changed = false
  await prepareRepos(userId, sandbox.id, repos, {
    ...(firstMessage === undefined ? { onBase: true } : { firstMessage }),
    keep: () => (changed = true),
  })
  // Newer code: what the scripts did was for the older.
  if (changed) await forgetScripts(userId, sandbox.id)
}
