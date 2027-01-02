import type { Environment, EnvironmentSnapshot } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { newId } from '../lib/id.js'
import { prisma } from '../lib/prisma.js'
import type { MachineSize } from '../sandbox/types.js'
import { installAgentAhead } from './agent-run-service.js'
import { requireLicense } from './billing-service.js'
import { BINARY, callSandbox, DAEMON_LOG, ensureDaemon, SHELLS } from './daemon-service.js'
import { environmentRepos, hasSetupScript, repoEnvironmentVars, setupHash } from './environment-service.js'
import type { RepoRef } from './github-service.js'
import { historyFetched, prepareProject, prepareRepos, quote, sandboxRepos, writeRepoEnvFiles } from './repo-service.js'
import { canSnapshot, createSandbox, destroySandbox, execOnProvider, getSandbox, snapshotOnProvider } from './sandbox-service.js'
import { noteFileVars, updateEnvFiles } from './sandbox-vars.js'
import { runSetupScripts } from './script-service.js'
import { dropSpare, holdSpare } from './spare-sandboxes.js'
import { deleteUnusedSnapshots, noteUnusedSnapshots } from './unused-snapshots.js'

/*
 * An environment's machine, set up once and saved: its repos cloned, their
 * dependencies installed by the setup script, the agent there. A new task's
 * sandbox starts from it and only gets the latest commits.
 *
 * It's made on its own, in the background, on a sandbox of its own that's
 * thrown away after (never a task's: that one has the agent's work in it): the
 * first time once an environment is made or a task has run its setup, and
 * again when what it's made from changed, or it got old. One per sandbox key
 * and machine size, kept in the user's own account.
 *
 * What it must not hold: Lunal's variables (taken out of the .env files again;
 * the shared ones are never set on that sandbox), a git login (never set up
 * there), and the daemon with its token (stopped first).
 *
 * Nothing depends on it: a task whose sandbox can't start from it starts as
 * it would without.
 */

const DAY_MS = 24 * 60 * 60_000
/** Made again after this long: commits, and what the setup installs, move on. */
const MAX_AGE_MS = 7 * DAY_MS
/** One that failed is tried again after this, or once the environment is edited. */
const RETRY_MS = 6 * 60 * 60_000
/** How long the sandbox it's made on may live. */
const BUILD_LIFETIME_MS = 60 * 60_000
/** Still building after this: the server stopped half way. */
const STUCK_MS = BUILD_LIFETIME_MS + 10 * 60_000

type Row = EnvironmentSnapshot

/** The machine a sandbox is asked for: what a saved one is kept by. */
interface Machine {
  credentialId: string
  size?: string | null
  os?: string | null
}

const isLinux = (os: string | null | undefined) => !os || os === 'linux'

const find = (environmentId: string, { credentialId, size }: Machine) =>
  prisma.environmentSnapshot.findUnique({
    where: { environmentId_credentialId_size: { environmentId, credentialId, size: size ?? '' } },
  })

const sameRepos = (a: RepoRef[], b: RepoRef[]) =>
  a.length === b.length && a.every((repo, i) => repo.fullName.toLowerCase() === b[i]!.fullName.toLowerCase())

/** The environment's saved machine for a new sandbox with these repos, if there's one made from it as it is now. */
export const savedMachine = async (environment: Environment, machine: Machine, repos: RepoRef[]) => {
  if (!isLinux(machine.os) || !hasSetupScript(environment) || !sameRepos(repos, environmentRepos(environment))) return null
  const row = await find(environment.id, machine)
  return row?.externalId && row.setupHash === setupHash(environment) ? { ...row, externalId: row.externalId } : null
}

/** After a sandbox couldn't start from it (but could without it): it's not used again, and made anew later. */
export const dropSavedMachine = async (row: Row & { externalId: string }, error: unknown) => {
  console.warn('[environment] saved machine dropped', row.environmentId, row.provider, error instanceof Error ? error.message : error)
  const { credentialId, externalId } = row
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.environmentSnapshot.updateMany({
      where: { id: row.id, externalId },
      data: { externalId: null, builtAt: null, status: 'FAILED', error: 'New sandboxes couldn’t start from it.' },
    })
    if (count) await noteUnusedSnapshots(tx, [{ credentialId, externalId }])
  })
  await deleteUnusedSnapshots({ credentialId, externalId })
}

/** Its clones couldn't be brought up to date: still used, but made again with the next task. */
export const outdateSavedMachine = (snapshotId: string) =>
  prisma.environmentSnapshot.updateMany({ where: { externalId: snapshotId, status: 'READY' }, data: { builtAt: null } })

/** Whether it's time to make the machine (again). */
export const needsBuild = (
  row: Pick<Row, 'status' | 'externalId' | 'setupHash' | 'builtAt' | 'updatedAt'> | null,
  environment: Pick<Environment, 'updatedAt'>,
  hash: string,
  now = Date.now(),
) => {
  if (!row) return true
  const age = now - row.updatedAt.getTime()
  if (row.status === 'BUILDING') return age > STUCK_MS
  if (row.status === 'FAILED' && age < RETRY_MS && environment.updatedAt <= row.updatedAt) return false
  return !row.externalId || row.setupHash !== hash || now - (row.builtAt?.getTime() ?? 0) > MAX_AGE_MS
}

/** Takes the build: null when another server just did. */
const claim = async (row: Row | null, environment: Environment, machine: Machine, provider: string, hash: string) => {
  if (!row) {
    return prisma.environmentSnapshot
      .create({
        data: { environmentId: environment.id, credentialId: machine.credentialId, size: machine.size ?? '', provider, setupHash: hash },
      })
      .catch((error: unknown) => {
        if ((error as { code?: string })?.code === 'P2002') return null
        throw error
      })
  }
  const { count } = await prisma.environmentSnapshot.updateMany({
    where: { id: row.id, updatedAt: row.updatedAt },
    data: { status: 'BUILDING', error: null, log: null },
  })
  return count ? row : null
}

const build = async (environment: Environment, row: Row, hash: string, agentCredentialId: string | null) => {
  const { userId } = environment
  const { credentialId } = row
  const id = newId()
  const startedAt = Date.now()
  /** Given up for a task that needed the room. */
  let released = false
  const discard = () => destroySandbox(userId, id)
  holdSpare(id, {
    userId,
    credentialId,
    release: () => {
      released = true
      return discard()
    },
  })
  try {
    await createSandbox(userId, {
      id,
      purpose: 'snapshot',
      credentialId,
      size: (row.size as MachineSize) || undefined,
      timeoutMs: BUILD_LIFETIME_MS,
    })
    // Before it was there to be destroyed.
    if (released) throw new Error('given up')
    await ensureDaemon(userId, id)
    const repos = environmentRepos(environment)
    const [sandbox] = await Promise.all([
      repos.length ? prepareRepos(userId, id, repos, { onBase: true }) : prepareProject(userId, id),
      agentCredentialId ? installAgentAhead(userId, { id, setup: null }, agentCredentialId) : undefined,
    ])
    const files = repoEnvironmentVars(environment)
    await writeRepoEnvFiles(userId, id, sandboxRepos(sandbox), files)
    await noteFileVars(id, files)
    await runSetupScripts(userId, sandbox, environment)
    // Our variables come out of the files again; what the setup script wrote there itself stays.
    await updateEnvFiles(userId, await getSandbox(userId, id), { ...environment, repoEnvVars: null })
    await historyFetched(id)
    const first = sandboxRepos(sandbox)[0]
    const head =
      first && (await callSandbox(userId, id, 'exec', { command: `git -C ${quote(first.path)} rev-parse HEAD`, timeoutMs: 15_000 }))
    await execOnProvider(userId, id, {
      command: `pkill -x ${BINARY}; pkill -x ${SHELLS}; rm -f ${DAEMON_LOG}; sync; exit 0`,
      timeoutMs: 30_000,
    })
    const externalId = await snapshotOnProvider(userId, id, `lunal-${environment.id}-${startedAt.toString(36)}`)

    const unused = await prisma.$transaction(async (tx) => {
      // Written to before it's read: another build of it may have finished since, or be finishing now.
      const [current] = await tx.environmentSnapshot.updateManyAndReturn({
        where: { id: row.id },
        data: { status: 'READY' },
        select: { externalId: true },
      })
      await tx.environmentSnapshot.updateMany({
        where: { id: row.id },
        data: {
          externalId,
          builtAt: new Date(startedAt),
          setupHash: hash,
          commit: head?.stdout.trim() || null,
          repoPath: sandbox.repoPath,
        },
      })
      // The one it replaces; or this one, when the environment was deleted meanwhile.
      const unused = current ? current.externalId : externalId
      await noteUnusedSnapshots(tx, [{ credentialId, externalId: unused }])
      return unused
    })
    // Best effort: the sweep tries again.
    if (unused) await deleteUnusedSnapshots({ credentialId, externalId: unused }).catch(() => {})
    console.info('[environment] machine saved', { environmentId: environment.id, provider: row.provider, ms: Date.now() - startedAt })
  } catch (error) {
    if (released) {
      // No fault of its own: the next task starts it again.
      if (row.externalId) await prisma.environmentSnapshot.updateMany({ where: { id: row.id }, data: { status: 'READY', builtAt: null } })
      else await prisma.environmentSnapshot.deleteMany({ where: { id: row.id, externalId: null } })
      return
    }
    const message = error instanceof HttpError ? error.message : 'Something went wrong while saving it.'
    const [reason = message, ...output] = message.split('\n\n')
    await prisma.environmentSnapshot.updateMany({
      where: { id: row.id },
      data: { status: 'FAILED', error: reason, log: output.join('\n\n') || null },
    })
    console.warn('[environment] machine not saved', environment.id, row.provider, error instanceof HttpError ? error.code : error)
  } finally {
    await discard().catch((error: unknown) => {
      // Never made: nothing to destroy.
      if (error instanceof HttpError && error.status === 404) return
      console.warn('[environment] build sandbox left for the sweep', id, error instanceof Error ? error.message : error)
    })
    dropSpare(id)
  }
}

/** Users with one being made: one at a time each, to leave room for their tasks. */
const building = new Set<string>()

/**
 * Makes the environment's saved machine if it's missing or out of date.
 * Resolves when that's done; never throws, so it's for the background.
 */
export const refreshSavedMachine = async (environment: Environment, machine: Machine, agentCredentialId: string | null) => {
  const { userId } = environment
  if (!isLinux(machine.os) || !hasSetupScript(environment) || building.has(userId)) return
  building.add(userId)
  try {
    const credential = await prisma.providerCredential.findFirst({
      where: { id: machine.credentialId, userId, kind: 'SANDBOX', status: 'VALID', user: { prepareAhead: true } },
      select: { provider: true },
    })
    if (!credential || !canSnapshot(credential.provider)) return
    await requireLicense(userId)
    const hash = setupHash(environment)
    const row = await find(environment.id, machine)
    if (!needsBuild(row, environment, hash)) return
    const claimed = await claim(row, environment, machine, credential.provider, hash)
    if (claimed) await build(environment, claimed, hash, agentCredentialId)
  } catch (error) {
    console.warn('[environment] machine not saved', environment.id, error instanceof Error ? error.message : error)
  } finally {
    building.delete(userId)
  }
}

/** For an environment just made: its machine, on what the user's new tasks start with. */
export const saveNewEnvironment = async (environment: Environment) => {
  const user = await prisma.user.findUnique({
    where: { id: environment.userId },
    select: {
      defaultSandboxCredentialId: true,
      defaultAgentCredentialId: true,
      defaultSize: true,
      credentials: { where: { status: 'VALID' }, orderBy: { createdAt: 'asc' }, select: { id: true, kind: true } },
    },
  })
  if (!user) return
  const pick = (kind: 'SANDBOX' | 'AGENT', preferred: string | null) => {
    const keys = user.credentials.filter((key) => key.kind === kind)
    return (keys.find((key) => key.id === preferred) ?? keys[0])?.id ?? null
  }
  const credentialId = pick('SANDBOX', user.defaultSandboxCredentialId)
  if (credentialId) {
    await refreshSavedMachine(environment, { credentialId, size: user.defaultSize }, pick('AGENT', user.defaultAgentCredentialId))
  }
}
