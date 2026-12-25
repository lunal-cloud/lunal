import { DAEMON_TERMINAL_PATH } from '@lunal/shared'
import type { Sandbox } from '../generated/prisma/client.js'
import { errorReason } from '../lib/error-reason.js'
import { badRequest, conflict, HttpError, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { socketOpens } from '../lib/socket-probe.js'
import { getProvider } from '../sandbox/registry.js'
import { toHttpError } from '../sandbox/errors.js'
import {
  OVER_ACCOUNT_LIMIT,
  ProviderError,
  type Credentials,
  type ExecInput,
  type MachineSize,
  type SandboxOs,
  type SandboxProvider,
  type SandboxState,
} from '../sandbox/types.js'
import { daemonStatus, disconnectDaemon } from './daemon-gateway.js'
import {
  credentialSizes,
  getCredential,
  markCredentialInvalid,
  noteSizeRejected,
  requireProvider,
  revealCredentials,
} from './credential-service.js'

export const ACTIVE_STATUSES = ['STARTING', 'RUNNING', 'STOPPED'] as const
const DEFAULT_TIMEOUT_MS = 30 * 60_000

const isTerminal = (status: SandboxState) => status === 'TERMINATED' || status === 'ERROR'

/** An operating system's name, for messages. */
export const osName = (os: SandboxOs) => ({ linux: 'Linux', macos: 'macOS', windows: 'Windows' })[os]

export const toSandboxDto = (sandbox: Sandbox) => ({
  id: sandbox.id,
  provider: sandbox.provider,
  credentialId: sandbox.credentialId,
  externalId: sandbox.externalId,
  status: sandbox.status,
  template: sandbox.template,
  /** Its operating system: linux, macos or windows. */
  os: (sandbox.os ?? 'linux') as SandboxOs,
  pauseWhenIdle: sandbox.pauseWhenIdle,
  lastActiveAt: sandbox.lastActiveAt,
  lastError: sandbox.lastError,
  /** Each cloned repo: owner/name, base and work branches, path, pull request. */
  repos: Array.isArray(sandbox.repos) ? sandbox.repos : [],
  /** Where the agent works: the one repo, or the folder holding several. Null until cloned. */
  workPath: sandbox.repoPath,
  daemon: daemonStatus(sandbox.id),
  createdAt: sandbox.createdAt,
  terminatedAt: sandbox.terminatedAt,
})

/** One in a list, with the task it works for. */
export const toListedSandboxDto = ({ tasks, ...sandbox }: Sandbox & { tasks: { id: string; title: string }[] }) => ({
  ...toSandboxDto(sandbox),
  task: tasks[0] ?? null,
})

const setStatus = (id: string, status: SandboxState, lastError?: string) =>
  prisma.sandbox.update({
    where: { id },
    data: {
      status,
      ...(lastError !== undefined && { lastError }),
      ...(isTerminal(status) && { terminatedAt: new Date() }),
    },
  })

interface CallContext {
  provider: SandboxProvider
  credentialId: string
  /** Set for calls against an existing sandbox, so a vanished one can be detected. */
  live?: { sandboxId: string; externalId: string; credentials: Credentials }
}

/**
 * Runs a provider call and keeps our records in step with what the provider
 * reports: rejected keys flag the credential, a sandbox the provider no
 * longer knows is marked terminated.
 */
const providerCall = async <T>(context: CallContext, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    const name = context.provider.info.name

    if (error.kind === 'auth') await markCredentialInvalid(context.credentialId, name)

    // "Not found" may mean the sandbox is gone, or just something inside it.
    if (error.kind === 'not_found' && context.live) {
      const { sandboxId, externalId, credentials } = context.live
      const state = await context.provider.getState(credentials, externalId).catch(() => undefined)
      if (state === 'TERMINATED') {
        await setStatus(sandboxId, 'TERMINATED')
        throw new HttpError(410, 'sandbox_gone', `This sandbox no longer exists on ${name}.`)
      }
    }
    throw toHttpError(error, name)
  }
}

export const listSandboxes = (userId: string, options: { activeOnly: boolean }) =>
  prisma.sandbox.findMany({
    where: { userId, ...(options.activeOnly && { status: { in: [...ACTIVE_STATUSES] } }) },
    include: { tasks: { select: { id: true, title: true }, take: 1 } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })

export const getSandbox = async (userId: string, id: string) => {
  const sandbox = await prisma.sandbox.findFirst({ where: { id, userId } })
  if (!sandbox) throw notFoundError('Sandbox not found.')
  return sandbox
}

export interface CreateSandboxRequest {
  credentialId: string
  template?: string
  /** A provider snapshot to start from instead of the template. */
  snapshot?: string
  /** Ignored where the provider has no sizes. */
  size?: MachineSize
  /** Another operating system than Linux, where the provider offers it. */
  os?: SandboxOs
  env?: Record<string, string>
  /** Lifetime. Also the fallback when `pauseWhenIdle` is asked of a provider that can't pause. */
  timeoutMs?: number
  ports?: number[]
  /** Pause after the user's idle timeout instead of dying at `timeoutMs`, where the provider can. */
  pauseWhenIdle?: boolean
}

/** Idle timeouts by user, so frequent calls don't each hit the database. */
const idleCache = new Map<string, { ms: number; at: number }>()
const IDLE_CACHE_MS = 60_000

/** How long the user's sandboxes may sit idle before pausing. */
export const idleTimeoutMs = async (userId: string) => {
  const cached = idleCache.get(userId)
  if (cached && Date.now() - cached.at < IDLE_CACHE_MS) return cached.ms
  const { sandboxIdleMinutes } = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { sandboxIdleMinutes: true },
  })
  const ms = sandboxIdleMinutes * 60_000
  idleCache.set(userId, { ms, at: Date.now() })
  return ms
}

export const SETTING_LIMITS = {
  sandboxIdleMinutes: { min: 1, max: 60 },
  sandboxDeleteDays: { min: 1, max: 90 },
} as const

/** Idle minutes apply from the next activity on running sandboxes; delete days at the next sweep. */
export const updateSandboxSettings = async (
  userId: string,
  input: {
    sandboxIdleMinutes?: number
    sandboxDeleteDays?: number
    defaultAgentCredentialId?: string | null
    defaultModel?: string | null
    defaultEffort?: string | null
    defaultSandboxCredentialId?: string | null
    defaultSize?: string | null
  },
) => {
  const user = await prisma.user.update({ where: { id: userId }, data: input })
  if (input.sandboxIdleMinutes !== undefined) {
    idleCache.delete(userId)
    // Running sandboxes pick up the new value on their next call.
    const sandboxes = await prisma.sandbox.findMany({ where: { userId, pauseWhenIdle: true }, select: { id: true } })
    for (const sandbox of sandboxes) {
      const entry = awake.get(sandbox.id)
      if (entry) entry.deadline = 0
    }
  }
  return user
}

/** Throws when this sandbox key's account can't run Lunal's sandboxes at all, before one is made (Daytona's lower tiers). */
const preflight = async (provider: SandboxProvider, credential: Parameters<typeof revealCredentials>[0] & { id: string }) => {
  if (!provider.preflight) return
  await providerCall({ provider, credentialId: credential.id }, () => provider.preflight!(revealCredentials(credential)))
}

/** Throws when this key's plan doesn't run the OS (Instabox's free plan: no Macs or Windows), as the OS menu shows it locked. */
const requirePlatformAllowed = async (userId: string, credentialId: string, provider: SandboxProvider, os?: SandboxOs) => {
  if (!os || os === 'linux') return
  const reason = (await credentialSizes(userId, credentialId)).lockedPlatforms?.[os]
  if (reason) throw badRequest('os_unavailable', `${osName(os)} on ${provider.info.name}: ${reason}.`)
}

/** For a new task: the sandbox key's account can run Lunal's sandboxes, and its provider and plan run this OS. */
export const checkSandboxKey = async (userId: string, credentialId: string, os?: SandboxOs) => {
  const credential = await getCredential(userId, credentialId, 'SANDBOX')
  const provider = requireProvider(credential.provider)
  if (os && os !== 'linux' && !provider.info.platforms?.some((platform) => platform.os === os)) {
    throw badRequest('os_unavailable', `${provider.info.name} doesn’t run ${osName(os)} sandboxes.`)
  }
  await requirePlatformAllowed(userId, credential.id, provider, os)
  await preflight(provider, credential)
}

export const createSandbox = async (userId: string, input: CreateSandboxRequest) => {
  const credential = await getCredential(userId, input.credentialId, 'SANDBOX')
  const provider = requireProvider(credential.provider)

  if (credential.status === 'INVALID') {
    throw conflict('credential_invalid', `${provider.info.name} rejected this credential. Update the API key first.`)
  }

  await preflight(provider, credential)

  const os = input.os && input.os !== 'linux' ? input.os : undefined
  const platform = os ? provider.info.platforms?.find((candidate) => candidate.os === os) : undefined
  if (os && !platform) throw badRequest('os_unavailable', `${provider.info.name} doesn’t run ${osName(os)} sandboxes.`)
  await requirePlatformAllowed(userId, credential.id, provider, os)
  if (os && input.snapshot) throw badRequest('os_unavailable', `A ${osName(os)} sandbox can’t start from a snapshot.`)

  const template = input.snapshot ? `snapshot:${input.snapshot}` : input.template?.trim() || provider.info.defaultTemplate || null
  // With this account's limits: those the provider tells us, and sizes it turned down before. One OS's fixed machine has no size.
  const option =
    input.size && (!platform || platform.sizes)
      ? (await credentialSizes(userId, credential.id)).sizes.find((candidate) => candidate.id === input.size)
      : undefined
  if (option && platform?.sizes && !platform.sizes.includes(option.id)) {
    throw badRequest('size_unavailable', `${osName(platform.os)} on ${provider.info.name} doesn’t come in this size. Pick another.`)
  }
  if (option?.unavailable) {
    const cap = credential.sizeCap as { reason?: string } | null
    const why = option.unavailable === OVER_ACCOUNT_LIMIT && cap?.reason ? `${provider.info.name}: ${cap.reason}` : option.unavailable
    throw badRequest('size_unavailable', `${why}. Pick a smaller size.`)
  }
  const size = option?.id
  const pauseWhenIdle = !!input.pauseWhenIdle && provider.info.capabilities.pauseWhenIdle && platform?.pauseWhenIdle !== false
  // Pausing ones: the idle time. Ones Lunal pauses or saves when idle, and keeps up while used: the idle time and room for that.
  // The rest have a fixed lifetime: a task's gets the provider's longest (Lunal saves the work before it ends).
  const fixedLifetime = !pauseWhenIdle && !(input.pauseWhenIdle && provider.keepAwake)
  const timeoutMs = pauseWhenIdle
    ? await idleTimeoutMs(userId)
    : !fixedLifetime
      ? (await idleTimeoutMs(userId)) + RETIRE_MARGIN_MS
      : input.pauseWhenIdle && provider.info.maxLifetimeMs
        ? provider.info.maxLifetimeMs
        : (input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  // Counted from before the provider call, so it's never later than the provider's.
  const expiresAt = fixedLifetime ? new Date(Date.now() + timeoutMs) : null

  // Record first, so the provider-side sandbox can be tagged with our id and
  // a crash mid-create leaves a traceable row rather than an invisible VM.
  const sandbox = await prisma.sandbox.create({
    data: { userId, credentialId: credential.id, provider: provider.info.id, template, os: os ?? null, pauseWhenIdle, expiresAt },
  })

  try {
    const created = await providerCall({ provider, credentialId: credential.id }, async () => {
      try {
        return await provider.create(revealCredentials(credential), {
          sandboxId: sandbox.id,
          template: input.snapshot ? undefined : (template ?? undefined),
          snapshot: input.snapshot,
          size,
          os,
          env: input.env,
          timeoutMs,
          pauseWhenIdle,
          ports: input.ports,
          labels: { 'lunal-sandbox-id': sandbox.id, 'lunal-user-id': userId },
        })
      } catch (error) {
        // Too big for this account: that size and bigger get locked for this key.
        if (option) await noteSizeRejected(credential.id, option, error).catch(() => {})
        throw error
      }
    })
    const { count } = await prisma.sandbox.updateMany({
      where: { id: sandbox.id, status: 'STARTING' },
      data: { externalId: created.externalId, status: created.state, ...(created.template && { template: created.template }) },
    })
    if (count === 0) {
      // Destroyed while the provider was still creating it: don't leak the VM.
      await provider.destroy(revealCredentials(credential), created.externalId).catch(() => {})
      await prisma.sandbox.update({ where: { id: sandbox.id }, data: { externalId: created.externalId } })
      throw conflict('sandbox_cancelled', 'Sandbox was terminated while starting.')
    }
    return await prisma.sandbox.findUniqueOrThrow({ where: { id: sandbox.id } })
  } catch (error) {
    if (error instanceof HttpError && error.code === 'sandbox_cancelled') throw error
    // HttpError messages are already client-safe; anything else stays in the logs.
    await setStatus(sandbox.id, 'ERROR', error instanceof HttpError ? error.message : 'Failed to start.')
    throw error
  }
}

/** Loads a sandbox the caller owns that is alive on the provider, plus what's needed to talk to it. */
export const resolveLive = async (userId: string, id: string) => {
  const sandbox = await getSandbox(userId, id)
  if (isTerminal(sandbox.status)) throw conflict('sandbox_not_running', `Sandbox is ${sandbox.status.toLowerCase()}.`)
  if (!sandbox.externalId) throw conflict('sandbox_starting', 'Sandbox is still starting.')

  const credential = await getCredential(userId, sandbox.credentialId)
  const provider = requireProvider(sandbox.provider)
  const externalId = sandbox.externalId
  const credentials = revealCredentials(credential)
  const context: CallContext = {
    provider,
    credentialId: credential.id,
    live: { sandboxId: sandbox.id, externalId, credentials },
  }
  return { sandbox, provider, externalId, credentials, context }
}

type Live = Awaited<ReturnType<typeof resolveLive>>

/** Slack past the needed deadline, so a burst of calls refreshes it at most about once a minute. */
const AWAKE_SLACK_MS = 60_000
/** A call that ends this much before its deadline hands the sandbox back to the idle timer at once. */
const SHRINK_AFTER_MS = 5 * 60_000
/**
 * Sandboxes that don't pause on their own live this much past their idle
 * time: Lunal pauses them, or saves their work and removes them, once they're
 * idle, and that save needs time before the provider's own timer ends them.
 */
export const RETIRE_MARGIN_MS = 20 * 60_000

/**
 * For sandboxes that pause when idle: the deadline last set on the provider,
 * the calls in flight, and a chain that keeps deadline updates in order.
 * In-process only; after a restart the first call sets a fresh deadline.
 */
const awake = new Map<string, { inflight: number; deadline: number; chain: Promise<unknown> }>()

/**
 * Runs `fn` against a live sandbox, keeping it up for `busyMs` (how long `fn`
 * may take) plus the user's idle timeout, and resuming it if it's paused.
 * When the last call ends, one that pauses on its own pauses after the idle
 * timeout; one that doesn't is paused or saved by Lunal then
 * (`retireIdleSandboxes`), and lives a margin longer for that. Without
 * keepAwake there's no deadline to move: its use is just recorded.
 * `countsAsUse: false` is for cleanup's own calls, which must not reset the
 * idle clock or look like an edit while a snapshot is being taken.
 */
const whileAwake = async <T>(
  userId: string,
  sandboxId: string,
  getLive: () => Promise<Live>,
  busyMs: number,
  fn: () => Promise<T>,
  options: { countsAsUse?: boolean } = {},
): Promise<T> => {
  let entry = awake.get(sandboxId)
  if (!entry) awake.set(sandboxId, (entry = { inflight: 0, deadline: 0, chain: Promise.resolve() }))
  const state = entry
  let idle = 0
  let shrink: () => Promise<void> = async () => {}
  // Count every call as busy, including providers without keepAwake.
  state.inflight++
  try {
    // Record use before any lookup or waiting so cleanup sees this call in its activity version.
    if (options.countsAsUse !== false) {
      await prisma.sandbox.updateMany({
        where: { id: sandboxId, status: { in: [...ACTIVE_STATUSES] } },
        data: { lastActiveAt: new Date(), status: 'RUNNING' },
      })
    }
    const live = await getLive()
    const { sandbox, provider, credentials, externalId, context } = live
    const keepAwake = provider.keepAwake
    const extendTo = (needed: number) => {
      // Publish the deadline only once the provider has actually extended the hold, and
      // never shorten one already set: a concurrent quicker call mustn't cut a longer call's hold.
      const desired = needed + AWAKE_SLACK_MS
      const update = state.chain.then(async () => {
        if (!keepAwake || state.deadline >= needed) return
        await providerCall(context, () => keepAwake(credentials, externalId, Math.max(60_000, desired - Date.now())))
        state.deadline = desired
      })
      state.chain = update.catch(() => {})
      return update
    }
    shrink = () => {
      const update = state.chain.then(async () => {
        if (!keepAwake || state.inflight > 0) return
        const want = Date.now() + idle
        if (state.deadline <= want + SHRINK_AFTER_MS) return
        await providerCall(context, () => keepAwake(credentials, externalId, Math.max(60_000, want - Date.now())))
        state.deadline = want
      })
      state.chain = update.catch(() => {})
      return update
    }
    if (!keepAwake) return await fn()
    // One that doesn't pause on its own also needs room for Lunal to pause or save it once idle.
    idle = (await idleTimeoutMs(userId)) + (sandbox.pauseWhenIdle ? 0 : RETIRE_MARGIN_MS)
    const needed = Date.now() + busyMs + idle
    // Wait for any pending deadline update/shrink before deciding: its result may cover this call or
    // leave a shorter hold this call must extend.
    await state.chain
    if (state.deadline < needed) {
      // Known up and not about to pause (the deadline set last is still ahead, and its daemon is
      // connected or the deadline outlasts this call): the provider hears about it meanwhile,
      // instead of the call waiting on it. Unknown (after a restart) or past: waits, as that may resume it.
      const ahead = state.deadline - Date.now()
      const upNow = ahead > 30_000 && (daemonStatus(sandbox.id).connected || ahead > busyMs + AWAKE_SLACK_MS)
      const extend = () =>
        extendTo(needed).catch((error: unknown) => {
          // The next call retries rather than trusting a deadline that never landed.
          state.deadline = 0
          throw error
        })
      if (upNow)
        void extend().catch((error: unknown) =>
          console.warn('[sandbox] keep awake', sandbox.id, error instanceof Error ? error.message : error),
        )
      else await extend()
    }
    return await fn()
  } finally {
    state.inflight--
    if (idle > 0) {
      const idleDeadline = Date.now() + idle
      if (state.inflight === 0 && state.deadline > idleDeadline + SHRINK_AFTER_MS) {
        void shrink().catch(() => {})
      }
    }
  }
}

/** Asks the provider for the current state and stores it. */
export const refreshSandbox = async (userId: string, id: string) => {
  const sandbox = await getSandbox(userId, id)
  if (isTerminal(sandbox.status) || !sandbox.externalId) return sandbox

  const { provider, credentials, externalId, context } = await resolveLive(userId, id)
  const state = await providerCall(context, () => provider.getState(credentials, externalId))
  return state === sandbox.status ? sandbox : setStatus(id, state)
}

/** How long a provider may take to say one sandbox's state, before the list goes on without it. */
const SYNC_TIMEOUT_MS = 15_000
/** Asked again sooner than this (a second tab), the last answer stands. */
const SYNC_EVERY_MS = 10_000
/** The last check of each user's sandboxes, or the one still running. */
const syncs = new Map<string, { at: number; done: Promise<void> }>()

const syncOne = async (sandbox: Sandbox) => {
  if (!sandbox.externalId || isSandboxBusy(sandbox.id)) return
  const { provider, credentials, externalId, context } = await resolveLive(sandbox.userId, sandbox.id)
  let timer: NodeJS.Timeout | undefined
  const state = await Promise.race([
    providerCall(context, () => provider.getState(credentials, externalId)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('no answer in time')), SYNC_TIMEOUT_MS)
    }),
  ]).finally(() => clearTimeout(timer))
  // Used while we asked: what it said may be from before.
  if (state === sandbox.status || isSandboxBusy(sandbox.id)) return
  const { count } = await prisma.sandbox.updateMany({
    where: { id: sandbox.id, status: sandbox.status },
    data: { status: state, ...(isTerminal(state) && { terminatedAt: new Date() }) },
  })
  if (count && isTerminal(state)) {
    awake.delete(sandbox.id)
    disconnectDaemon(sandbox.id)
  }
}

/**
 * Brings the user's sandboxes in step with their providers: one deleted or
 * paused in the provider's own dashboard is here too. One whose provider
 * can't be asked right now stays as it is.
 */
export const syncSandboxes = (userId: string) => {
  const now = Date.now()
  for (const [id, { at }] of syncs) if (now - at > 60_000) syncs.delete(id)
  const last = syncs.get(userId)
  if (last && now - last.at < SYNC_EVERY_MS) return last.done
  const done = (async () => {
    const sandboxes = await prisma.sandbox.findMany({ where: { userId, status: { in: [...ACTIVE_STATUSES] } }, take: 100 })
    const results = await Promise.allSettled(sandboxes.map(syncOne))
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        console.warn(
          '[sandbox] state check failed for',
          sandboxes[i]!.id,
          result.reason instanceof Error ? result.reason.message : result.reason,
        )
      }
    })
  })()
  syncs.set(userId, { at: now, done })
  return done
}

export const getSandboxPreviewUrl = async (userId: string, id: string, port: number) => {
  const live = await resolveLive(userId, id)
  const { provider, credentials, externalId, context } = live
  const getPreviewUrl = provider.getPreviewUrl
  if (!getPreviewUrl) throw new HttpError(400, 'preview_unsupported', `${provider.info.name} has no preview URLs of its own.`)
  return whileAwake(
    userId,
    id,
    () => Promise.resolve(live),
    0,
    () => providerCall(context, () => getPreviewUrl(credentials, externalId, port)),
  )
}

/** A link to a Windows or macOS sandbox's own screen, from its provider. Wakes it if it's paused. */
export const getSandboxScreen = async (userId: string, id: string, ttlMs: number) => {
  const live = await resolveLive(userId, id)
  const { sandbox, provider, credentials, externalId, context } = live
  const { name } = provider.info
  const screenLink = provider.screenLink
  if (!screenLink) {
    throw new HttpError(400, 'desktop_unsupported', `${name} can’t show a ${osName((sandbox.os ?? 'linux') as SandboxOs)} desktop.`)
  }
  const url = await whileAwake(
    userId,
    id,
    () => Promise.resolve(live),
    0,
    () => providerCall(context, () => screenLink(credentials, externalId, ttlMs)),
  )
  if (!url) {
    throw new HttpError(400, 'desktop_needs_personal_key', `${name} only shows the desktop with a personal API key, not a workspace’s.`)
  }
  return url
}

/** Ends the links to its screen, so none given out works any more. */
export const endSandboxScreen = async (userId: string, id: string) => {
  const { provider, credentials, externalId, context } = await resolveLive(userId, id)
  const endScreenLinks = provider.endScreenLinks
  if (endScreenLinks) await providerCall(context, () => endScreenLinks(credentials, externalId))
}

/** Browser URLs for sandbox ports, by sandbox and port: asking the provider, and trying one, takes a while. */
const browserUrls = new Map<string, { url: Promise<string | null>; until: number }>()
/** How long one is reused (a signed one's less, a minute before it stops working). */
const BROWSER_URL_REUSE_MS = 10 * 60_000
/** One that couldn't be asked for (the provider was down, a limit) is asked for again after this. */
const BROWSER_URL_RETRY_MS = 60_000
/** A port opened just now can take this long to be reachable (its name, its certificate). */
const BROWSER_URL_TRY_MS = 30_000

/**
 * A URL a browser can open WebSockets to a sandbox's daemon at, on `port`,
 * with nothing more, or null when its provider has none that works (see
 * getBrowserUrl). The sandbox must be up. Only makes things quicker, so a
 * provider that refuses is taken for one that has none, whatever its reason.
 */
export const getSandboxBrowserUrl = (userId: string, id: string, port: number) => {
  const key = `${id}:${port}`
  const now = Date.now()
  for (const [cached, { until }] of browserUrls) if (until <= now) browserUrls.delete(cached)
  const cached = browserUrls.get(key)
  if (cached) return cached.url
  const find = async () => {
    const { provider, credentials, externalId } = await resolveLive(userId, id)
    const found = await provider.getBrowserUrl?.(credentials, externalId, port)
    if (!found) return null
    if (found.expiresAt) entry.until = Math.min(entry.until, found.expiresAt - 60_000)
    if (await socketOpens(daemonSocketUrl(found.url, DAEMON_TERMINAL_PATH), BROWSER_URL_TRY_MS)) return found.url
    console.warn('[sandbox] no way straight to it', provider.info.id, id)
    return null
  }
  const entry = {
    until: now + BROWSER_URL_REUSE_MS,
    url: find().catch((error: unknown) => {
      console.warn('[sandbox] no url for its port', id, errorReason(error))
      entry.until = Date.now() + BROWSER_URL_RETRY_MS
      return null
    }),
  }
  browserUrls.set(key, entry)
  return entry.url
}

/** A path on the daemon's own port, from the browser's URL for it, as a WebSocket's. Keeps what the URL carries (a token). */
export const daemonSocketUrl = (base: string, path: string) => {
  const url = new URL(base)
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${path}`
  return url.toString()
}

/**
 * Runs `fn` against a live sandbox, keeping one that pauses when idle awake
 * for `busyMs` plus the idle timeout, and resuming it first if it's paused.
 */
export const withSandboxAwake = async <T>(
  userId: string,
  id: string,
  busyMs: number,
  fn: () => Promise<T>,
  options: { countsAsUse?: boolean } = {},
) => whileAwake(userId, id, () => resolveLive(userId, id), busyMs, fn, options)

/** Frequent activity (terminal input, agent events) records use at most this often. */
const TOUCHER_INTERVAL_MS = 1_000

/**
 * For frequent activity (typing in a terminal): a function that counts as
 * use of the sandbox, so one that pauses when idle stays awake. Cheap to
 * call often: bursts record at most once a second, with a trailing record
 * so the last edit in a burst isn't dropped; records never overlap.
 */
export const sandboxToucher = async (userId: string, id: string) => {
  const live = await resolveLive(userId, id)
  let last = 0
  let pending = false
  let trailing: ReturnType<typeof setTimeout> | null = null
  const run = () => {
    last = Date.now()
    pending = true
    void whileAwake(
      userId,
      id,
      () => Promise.resolve(live),
      0,
      async () => {},
    )
      .catch(() => {})
      .finally(() => {
        pending = false
      })
  }
  const later = (delay: number) => {
    if (trailing) return
    trailing = setTimeout(
      () => {
        trailing = null
        if (pending) later(TOUCHER_INTERVAL_MS)
        else run()
      },
      Math.max(0, delay),
    )
    trailing.unref?.()
  }
  return () => {
    if (pending) return
    const wait = TOUCHER_INTERVAL_MS - (Date.now() - last)
    if (wait <= 0) run()
    else later(wait)
  }
}

/**
 * Runs one command through the provider's own API. Only for starting the
 * daemon: everything else goes through it.
 */
export const execOnProvider = async (userId: string, id: string, input: ExecInput, options: { countsAsUse?: boolean } = {}) => {
  const live = await resolveLive(userId, id)
  const { provider, credentials, externalId, context, sandbox } = live
  const result = await whileAwake(
    userId,
    id,
    () => Promise.resolve(live),
    input.timeoutMs,
    () => providerCall(context, () => provider.exec(credentials, externalId, input)),
    options,
  )
  // Exec resumes a paused sandbox on most providers. Cleanup's own exec calls leave the
  // recorded status alone, so a failed cleanup doesn't turn a STOPPED sandbox into RUNNING.
  if (options.countsAsUse !== false && sandbox.status !== 'RUNNING') await setStatus(id, 'RUNNING')
  return result
}

/** A call through us is in flight on this sandbox. */
export const isSandboxBusy = (id: string) => (awake.get(id)?.inflight ?? 0) > 0

/** Destroys the provider-side sandbox, whatever our row says. Must succeed if it's already gone. */
/**
 * Pauses a sandbox that doesn't pause on its own, memory and all (the
 * provider's `pause`). The next call through us resumes it.
 */
export const pauseOnProvider = async (userId: string, sandbox: Sandbox) => {
  const provider = requireProvider(sandbox.provider)
  if (!provider.pause || !sandbox.externalId) return false
  const credential = await getCredential(userId, sandbox.credentialId)
  const context = { provider, credentialId: credential.id }
  // Serialize pause/reconcile with the sandbox's deadline chain, so calls arriving
  // meanwhile wait for its outcome and then resume/keep it awake as needed.
  let entry = awake.get(sandbox.id)
  if (!entry) awake.set(sandbox.id, (entry = { inflight: 0, deadline: 0, chain: Promise.resolve() }))
  const state = entry
  const run = state.chain.then(async () => {
    const pending = state.deadline
    await providerCall(context, () => provider.pause!(revealCredentials(credential), sandbox.externalId!))
    // The VM is paused now: any later call must keepAwake (resume) it.
    state.deadline = 0
    // A call or edit that arrived while pausing must not run against a paused VM:
    // resume it and let the next idle sweep pause it again.
    const latest = await prisma.sandbox.findUnique({ where: { id: sandbox.id }, select: { lastActiveAt: true } })
    const active = state.inflight > 0 || (latest && latest.lastActiveAt.getTime() !== sandbox.lastActiveAt.getTime())
    if (active && provider.keepAwake) {
      const idle = (await idleTimeoutMs(userId)) + (sandbox.pauseWhenIdle ? 0 : RETIRE_MARGIN_MS)
      const resumeMs = Math.max(60_000, idle, pending - Date.now())
      const resumed = await providerCall(context, () =>
        provider.keepAwake!(revealCredentials(credential), sandbox.externalId!, resumeMs),
      ).then(
        () => true,
        () => false,
      )
      if (resumed) {
        state.deadline = Date.now() + resumeMs
        return false
      }
    }
    // Guard the STOPPED transition on the observed activity version. A call that
    // raced the pause is queued behind this chain and will resume with keepAwake.
    const { count } = await prisma.sandbox.updateMany({
      where: { id: sandbox.id, status: 'RUNNING', lastActiveAt: sandbox.lastActiveAt },
      data: { status: 'STOPPED' },
    })
    return count > 0
  })
  state.chain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export const destroyOnProvider = async (userId: string, sandbox: Sandbox) => {
  awake.delete(sandbox.id)
  disconnectDaemon(sandbox.id)
  if (!sandbox.externalId) return
  // A provider Lunal no longer offers can't be reached: the sandbox is only marked ended here.
  const provider = getProvider(sandbox.provider)
  if (!provider) return
  const credential = await getCredential(userId, sandbox.credentialId)
  await providerCall({ provider, credentialId: credential.id }, () => provider.destroy(revealCredentials(credential), sandbox.externalId!))
}

/** Deletes a provider snapshot. Idempotent; a key that no longer works leaves it behind. */
export const deleteProviderSnapshot = async (userId: string, credentialId: string, snapshotId: string) => {
  const credential = await getCredential(userId, credentialId)
  const provider = requireProvider(credential.provider)
  if (!provider.deleteSnapshot) return
  await providerCall({ provider, credentialId }, () => provider.deleteSnapshot!(revealCredentials(credential), snapshotId))
}

/** Destroys the sandbox on the provider. Idempotent. */
export const destroySandbox = async (userId: string, id: string) => {
  const sandbox = await getSandbox(userId, id)
  if (isTerminal(sandbox.status)) return sandbox
  await destroyOnProvider(userId, sandbox)
  return setStatus(id, 'TERMINATED')
}
