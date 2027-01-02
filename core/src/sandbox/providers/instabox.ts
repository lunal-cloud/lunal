import { randomUUID } from 'node:crypto'
import {
  sizeOptions,
  type Credentials,
  type MachineSize,
  type ProviderErrorKind,
  type SandboxProvider,
  type SandboxState,
} from '../types.js'
import { classifyHttp, ProviderHttpError, restClient } from '../rest.js'
import { MAX_OUTPUT_BYTES, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Instabox: Firecracker microVMs (Debian, Docker inside) with a persistent
 * /data disk. They pause after 30 idle minutes, keeping their memory, and
 * wake on the next command; an activity lease keeps one up for a while.
 * Lifecycle calls return an operation to wait on. Its HTTP API directly. A
 * sandbox starts from the agent-browser template; the daemon is installed at
 * start.
 *
 * It also runs macOS (a leased Mac, one size, never paused) and Windows
 * Server (pauses like Linux; commands run in Git Bash), on its Pro plan and up.
 */

const ID = 'instabox'
const API = 'https://api.instabox.sh/v1'
const TEMPLATE = 'agent-browser'
/** Instabox's idle pause when a create names none, which the free plan can't change. */
const IDLE_PAUSE_S = 30 * 60
/** The shortest idle pause a paid plan can have; the longest is IDLE_PAUSE_S. */
const MIN_IDLE_PAUSE_S = 5 * 60
/** Lunal's one lease per sandbox, renewed by each keepAwake. */
const LEASE = 'lunal'
const READY_TIMEOUT_MS = 5 * 60_000
/** A Mac takes longer to come up than a microVM. */
const MAC_READY_TIMEOUT_MS = 15 * 60_000
/** Saving a snapshot waits its turn in Instabox's queue, then uploads the disks. */
const SNAPSHOT_TIMEOUT_MS = 10 * 60_000
const MAX_EXEC_S = 600

/** The template each operating system starts from. */
const OS_TEMPLATES = { macos: 'macos', windows: 'windows' } as const
/** Windows comes in 4/8 (its default), 8/16 and 16/32: Lunal's sizes with the same machine. */
const WINDOWS_SIZES: MachineSize[] = ['small', 'medium', 'large']

/**
 * Instabox's sizes have 2 GB per CPU (2/4 up to 32/64): each of Lunal's
 * sizes gets the one with its memory. 4/8 is the default, and the only
 * size on the free plan.
 */
const SIZES: Record<MachineSize, { cpus: number; memoryGB: number }> = {
  xsmall: { cpus: 2, memoryGB: 4 },
  small: { cpus: 4, memoryGB: 8 },
  medium: { cpus: 8, memoryGB: 16 },
  large: { cpus: 16, memoryGB: 32 },
  xlarge: { cpus: 32, memoryGB: 64 },
}

type MachineStatus =
  | 'creating'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'suspending'
  | 'suspended'
  | 'resuming'
  | 'deleting'
  | 'deleted'
  | 'error'

interface Machine {
  id: string
  state: MachineStatus
  operationId?: string | null
  storage?: { synced?: boolean }
  /** False for a Mac, which is never paused: no lease to keep it up. */
  suspendable?: boolean
  /** Its idle pause; 0 when it has none. */
  autoSuspendAfterSeconds?: number
}

interface Operation {
  id: string
  machineId?: string
  type: string
  state: 'queued' | 'running' | 'succeeded' | 'failed'
  error?: { code?: string; message?: string } | null
}

interface Snapshot {
  id: string
  status: 'pending' | 'ready' | 'failed'
  error?: string | null
}

/** Codes Instabox answers with 403 that are about the plan, not the key. */
const PLAN_CODES = new Set([
  'spec_not_allowed',
  'template_not_allowed',
  'template_job_only',
  'template_limit',
  'quota_exceeded',
  'credit_exhausted',
  'spend_limit_reached',
  'subscription_required',
  'payment_method_required',
  'early_allowance_ended',
  'minimum_lease_required',
])

/** By Instabox's error code first: its 403s are mostly plan limits, which aren't a bad key. */
const classify = (error: unknown): ProviderErrorKind | undefined => {
  const code = (error as { code?: string })?.code
  if (code === 'rate_limited' || code === 'concurrency_limit') return 'rate_limited'
  if (code && PLAN_CODES.has(code)) return 'quota_exceeded'
  if (code === 'no_capacity' || code === 'host_unavailable' || code === 'kernel_unavailable' || code === 'template_unavailable')
    return 'unavailable'
  return classifyHttp(error)
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const auth = (credentials: Credentials) => ({ Authorization: `Bearer ${credentials.apiKey}` })

const api = (credentials: Credentials) => restClient(API, auth(credentials))

/** For lifecycle calls, which each need their own Idempotency-Key. */
const lifecycle = (credentials: Credentials, headers: Record<string, string> = {}) =>
  restClient(API, { ...auth(credentials), 'Idempotency-Key': `lunal-${randomUUID()}`, ...headers })

const machinePath = (id: string) => `/machines/${encodeURIComponent(id)}`

const isGone = (error: unknown) =>
  error instanceof ProviderHttpError && (error.status === 404 || error.status === 410 || error.code === 'not_found')

const isBusy = (error: unknown) => error instanceof ProviderHttpError && error.code === 'operation_conflict'

const isNotRunning = (error: unknown) => error instanceof ProviderHttpError && error.code === 'machine_not_running'

/** Shutting down or booting, though it may still say it's running. */
const isBetweenStates = (error: unknown) => isNotRunning(error) || (error instanceof ProviderHttpError && error.code === 'host_unavailable')

/** A call that may work if made again: no answer, or one from a server in trouble. */
const isPassing = (error: unknown) =>
  !(error instanceof ProviderHttpError) || error.status === 408 || error.status === 429 || error.status >= 500

const toState = (status: MachineStatus): SandboxState => {
  switch (status) {
    case 'running':
      return 'RUNNING'
    case 'stopping':
    case 'stopped':
    case 'suspending':
    case 'suspended':
      return 'STOPPED'
    case 'deleting':
    case 'deleted':
      return 'TERMINATED'
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

/** How many times in a row asking how an operation goes may fail before it's given up on. */
const MAX_POLL_FAILURES = 5

/** Waits for an operation to end (long polls), and throws its error if it failed. */
const settle = async (credentials: Credentials, operation: Operation, timeoutMs = READY_TIMEOUT_MS) => {
  const deadline = Date.now() + timeoutMs
  let current = operation
  let failures = 0
  while (current.state !== 'succeeded' && current.state !== 'failed') {
    if (Date.now() > deadline) throw Object.assign(new Error(`Instabox's ${current.type} took too long.`), { name: 'TimeoutError' })
    try {
      current = await api(credentials)<Operation>('GET', `/operations/${encodeURIComponent(current.id)}`, {
        query: { wait: '25s' },
        timeoutMs: 40_000,
      })
      failures = 0
    } catch (error) {
      // The operation goes on without us: one bad answer doesn't end the wait.
      if (!isPassing(error) || ++failures >= MAX_POLL_FAILURES) throw error
      await new Promise((resolve) => setTimeout(resolve, 1_000 * failures))
    }
  }
  if (current.state === 'failed') {
    const code = current.error?.code
    throw new ProviderHttpError(
      code === 'no_capacity' ? 503 : 500,
      current.error?.message || `Instabox couldn't ${current.type} the sandbox.`,
      code,
    )
  }
  return current
}

/** Makes a call again, every 2 s, while its error is one that passes. */
const retryWhile = async <T>(passes: (error: unknown) => boolean, fn: () => Promise<T>, timeoutMs = 2 * 60_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      if (!passes(error) || Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
  }
}

/** Retries a call while another operation on the sandbox is still running. */
const whenFree = <T>(fn: () => Promise<T>) => retryWhile(isBusy, fn)

const getMachine = (credentials: Credentials, id: string) => api(credentials)<Machine>('GET', machinePath(id))

const removeSnapshot = async (credentials: Credentials, snapshotId: string) => {
  try {
    await lifecycle(credentials, { 'X-Confirm-Delete': snapshotId })('DELETE', `/snapshots/${encodeURIComponent(snapshotId)}`)
  } catch (error) {
    if (!isGone(error)) throw error
  }
}

/** Waits until a snapshot is saved: before that, a create from it is refused. */
const snapshotReady = async (credentials: Credentials, snapshot: Snapshot) => {
  const deadline = Date.now() + SNAPSHOT_TIMEOUT_MS
  let current = snapshot
  while (current.status !== 'ready') {
    if (current.status === 'failed') throw new Error(current.error || "Instabox couldn't save the snapshot.")
    if (Date.now() > deadline) throw Object.assign(new Error('Instabox took too long to save the snapshot.'), { name: 'TimeoutError' })
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    current = await api(credentials)<Snapshot>('GET', `/snapshots/${encodeURIComponent(snapshot.id)}`)
  }
}

/** Runs a start, resume or stop and waits for it. */
const transition = async (credentials: Credentials, id: string, action: 'start' | 'resume' | 'stop', body?: unknown) =>
  settle(credentials, await whenFree(() => lifecycle(credentials)<Operation>('POST', `${machinePath(id)}/${action}`, { body: body ?? {} })))

/** Brings a paused or stopped sandbox back up; one already up is left alone. Says what it found. */
const ensureRunning = async (credentials: Credentials, id: string) => {
  const machine = await getMachine(credentials, id)
  const { state } = machine
  if (state === 'suspended' || state === 'suspending') await transition(credentials, id, 'resume')
  // A Mac's start may open a new lease of it, which needs the consent its create gave.
  else if (state === 'stopped' || state === 'stopping') {
    await transition(credentials, id, 'start', machine.suspendable === false ? { acceptMinimumLease: true } : undefined)
  }
  return machine
}

/** A single-quoted shell word. */
const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/** Variables Instabox refuses at create, besides INSTABOX_* and SSH_*. */
const RESERVED_VARS = new Set(
  `PATH ENV BASH_ENV HOSTNAME USER LOGNAME SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE CURL_CA_BUNDLE
  NODE_EXTRA_CA_CERTS`.split(/\s+/),
)
/** Refused on Macs only: zsh's own. */
const MAC_RESERVED_VARS = new Set('status path options HISTSIZE USERNAME ZDOTDIR'.split(' '))
/** Refused too, and the shell's or the session's own: set to something else, they'd break it. */
const SHELL_VARS = new Set(
  `HOME IFS OLDPWD PWD SHELL SHLVL BASHOPTS BASH_VERSINFO EUID PPID SHELLOPTS UID TERM XDG_RUNTIME_DIR
  DBUS_SESSION_BUS_ADDRESS`.split(/\s+/),
)
/** What a create takes: this much in all, in this many variables. */
const MAX_CREATE_VARS_BYTES = 32 * 1024
const MAX_CREATE_VARS = 128

/** Windows' names are the same in any case: its PATH is often written Path. */
const nameOn = (os: 'macos' | 'windows' | undefined, name: string) => (os === 'windows' ? name.toUpperCase() : name)

/** Splits variables into those a create takes and those only the sandbox's profile can set. */
const splitVars = (env: Record<string, string>, os: 'macos' | 'windows' | undefined) => {
  const atCreate: Record<string, string> = {}
  const inProfile: Record<string, string> = {}
  let bytes = 0
  let count = 0
  for (const [given, value] of Object.entries(env)) {
    const known = nameOn(os, given)
    if (SHELL_VARS.has(known)) {
      console.warn(`[sandbox:${ID}] ${given} is the shell's own variable: not set`)
      continue
    }
    // As JSON, which is never less than what Instabox counts.
    const size = Buffer.byteLength(JSON.stringify({ [given]: value }))
    const refused =
      RESERVED_VARS.has(known) ||
      (os === 'macos' && MAC_RESERVED_VARS.has(known)) ||
      /^(INSTABOX|SSH)_/.test(known) ||
      count >= MAX_CREATE_VARS ||
      bytes + size > MAX_CREATE_VARS_BYTES
    if (!refused) {
      atCreate[given] = value
      bytes += size
      count++
    } else if (os === 'macos') {
      // The profile below is bash's; a Mac's own shell is zsh.
      console.warn(`[sandbox:${ID}] a Mac doesn't take the variable ${given}: not set`)
    } else {
      inProfile[known === 'PATH' ? known : given] = value
    }
  }
  return { atCreate, inProfile }
}

/** An exec's stdin holds 1 MiB. */
const MAX_STDIN_BYTES = 1024 * 1024

/** Variables every session starts with, and how to tell that one still has the system's value. */
const SYSTEM_VALUES: Record<string, string> = { USER: 'id -un', LOGNAME: 'id -un', USERNAME: 'id -un', HOSTNAME: 'hostname' }

/**
 * The profile's line for a variable. Only a default: a shell given another
 * value (one changed since the sandbox was made, or emptied) keeps it.
 */
const profileLine = (name: string, value: string) => {
  if (name === 'PATH') {
    // Before the system's folders, not instead: without those nothing would run. An empty entry would be the current folder.
    const folders = value.split(':').filter(Boolean).join(':')
    return folders && `export PATH=${shellQuote(folders)}:"$PATH"\n`
  }
  const system = SYSTEM_VALUES[name]
  const isOwn = system ? `[ -n "\${${name}+x}" ] && [ "$${name}" != "$(${system})" ]` : `[ -n "\${${name}+x}" ]`
  return `${isOwn} || export ${name}=${shellQuote(value)}\n`
}

/**
 * Sets variables a create doesn't take in a file the login profile reads.
 * Exec's shells are login ones, so the daemon and agents get them. The file is
 * replaced whole, and removed when there are none: a snapshot brings the one
 * of the sandbox it was saved from.
 */
const writeProfileVars = async (credentials: Credentials, id: string, env: Record<string, string>) => {
  const parts: string[] = []
  for (const [name, value] of Object.entries(env)) {
    const line = profileLine(name, value)
    if (!line) continue
    const last = parts.at(-1)
    if (last !== undefined && Buffer.byteLength(last) + Buffer.byteLength(line) <= MAX_STDIN_BYTES) parts[parts.length - 1] = last + line
    else parts.push(line)
  }
  const profile = [
    // Bash reads only the first of its profiles there is. A new one hides ~/.bashrc from Lunal's terminals, so it loads it.
    'PROFILE=',
    'for FILE in .bash_profile .bash_login .profile; do if [ -f "$HOME/$FILE" ]; then PROFILE="$HOME/$FILE"; break; fi; done',
    'if [ -z "$PROFILE" ]; then',
    '  PROFILE="$HOME/.profile"',
    `  printf '%s\\n' 'if [ -n "$BASH_VERSION" ] && [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi' > "$PROFILE"`,
    'fi',
    `grep -qsF .lunal/env "$PROFILE" || printf '\\n%s\\n' 'if [ -f "$HOME/.lunal/env" ]; then . "$HOME/.lunal/env"; fi' >> "$PROFILE"`,
  ]
  const steps = parts.map((stdin, i) => ({
    lines: ['umask 077', 'mkdir -p "$HOME/.lunal"', `cat ${i ? '>>' : '>'} "$HOME/.lunal/env"`, ...(i === parts.length - 1 ? profile : [])],
    stdin,
  }))
  for (const { lines, stdin } of steps.length ? steps : [{ lines: ['rm -f "$HOME/.lunal/env"'], stdin: undefined }]) {
    const result = await api(credentials)<{ exitCode: number; stderr?: string }>('POST', `${machinePath(id)}/exec`, {
      body: { cmd: ['set -e', ...lines].join('\n'), stdin, timeoutSeconds: 60 },
      timeoutMs: 90_000,
    })
    if (result.exitCode !== 0) throw new Error(`Couldn't set the sandbox's variables: ${(result.stderr ?? '').trim().slice(-300)}`)
  }
}

const removeMachine = async (credentials: Credentials, id: string) => {
  try {
    await whenFree(() => lifecycle(credentials, { 'X-Confirm-Delete': id })('DELETE', machinePath(id)))
  } catch (error) {
    if (!isGone(error)) throw error
  }
}

/** Marks which create made a sandbox, to find one whose id never reached us. */
const CREATE_LABEL = 'lunal-create'
/** How long to go on trying to delete a failed create's sandbox: a create still running holds it off. */
const CLEANUP_TIMEOUT_MS = 60 * 60_000

/**
 * Deletes what a failed create left, whose id its caller never learns. Waits
 * for that a little while; past it, goes on trying in the background.
 */
const cleanUpCreate = async (credentials: Credentials, createId: string, externalId: string | undefined) => {
  let id = externalId
  const remove = async () => {
    id ??= (await api(credentials)<{ machines: Machine[] }>('GET', '/machines', { query: { metadata: `${CREATE_LABEL}:${createId}` } }))
      .machines[0]?.id
    if (id) await removeMachine(credentials, id)
  }
  const passes = (error: unknown) => isBusy(error) || isPassing(error)
  try {
    await retryWhile(passes, remove)
  } catch {
    void retryWhile(passes, remove, CLEANUP_TIMEOUT_MS).catch((error: unknown) =>
      console.warn(`[sandbox:${ID}] left behind`, id ?? `${CREATE_LABEL}:${createId}`, error instanceof Error ? error.message : error),
    )
  }
}

/** The idle pause to ask for: whole minutes, within what Instabox takes. Leases hold off a longer one. */
const idlePauseS = (timeoutMs: number) => Math.min(IDLE_PAUSE_S, Math.max(MIN_IDLE_PAUSE_S, Math.ceil(timeoutMs / 60_000) * 60))

/**
 * Output with a note where it was cut. Instabox keeps the first 1 MiB of each
 * stream and says only that one was cut: it's the one that long (a character
 * cut in half may leave it a little short), else the longer.
 */
const outputsOf = ({ stdout = '', stderr = '', truncated = false }: { stdout?: string; stderr?: string; truncated?: boolean }) => {
  const sizes = [stdout, stderr].map((text) => Buffer.byteLength(text))
  const full = Math.min(MAX_OUTPUT_BYTES - 4, Math.max(...sizes))
  const [out, err] = [stdout, stderr].map((text, i) =>
    truncated && sizes[i]! >= full && sizes[i]! <= MAX_OUTPUT_BYTES
      ? `${text}\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]`
      : truncateOutput(text),
  )
  return { stdout: out!, stderr: err! }
}

export const instaboxProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Instabox',
    description: 'Firecracker microVMs with Docker inside that pause with their memory when idle and wake on the next command.',
    website: 'https://instabox.sh',
    keysUrl: 'https://dashboard.instabox.sh/api-keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'ibk_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Template',
    defaultTemplate: TEMPLATE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions((id) => SIZES[id]),
    platforms: [
      { os: 'macos', fixedLabel: 'Mac, 24 GB', pauseWhenIdle: false, note: 'Pro plan · $0.50/hour, 24-hour minimum' },
      { os: 'windows', sizes: WINDOWS_SIZES, note: 'Pro plan · license $0.04/CPU-hour' },
    ],
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials)('GET', '/machines', { query: { limit: '1' } })
    }),

  // The sizes this key's workspace may create: on the free plan, 4 CPU / 8 GB alone, so the rest lock and it's picked.
  sizeLimits: async (credentials) => {
    try {
      const me = await api(credentials)<{ allowedSpecs?: { vcpus: number; memMiB: number }[]; org?: { tier?: string } }>('GET', '/me', {
        timeoutMs: 10_000,
      })
      const specs = me.allowedSpecs ?? []
      // Macs and Windows machines are for Pro and up: the free plan's are locked before a start, not refused at one.
      const lockedPlatforms = me.org?.tier === 'free' ? { macos: 'Needs Pro plan', windows: 'Needs Pro plan' } : undefined
      if (!specs.length) return { maxCpus: null, maxMemoryGB: null, lockedPlatforms }
      return {
        maxCpus: Math.max(...specs.map((spec) => spec.vcpus)),
        maxMemoryGB: Math.max(...specs.map((spec) => spec.memMiB)) / 1024,
        allowed: specs.map((spec) => ({ cpus: spec.vcpus, memoryGB: spec.memMiB / 1024 })),
        lockedPlatforms,
      }
    } catch {
      return { maxCpus: null, maxMemoryGB: null }
    }
  },

  create: (credentials, input) =>
    call(async () => {
      const { os } = input
      // A Mac has one size; Windows only some, each the same machine as Linux's.
      const spec = os === 'macos' ? SIZES.small : SIZES[input.size ?? 'small']
      const lifetimeS = Math.ceil(input.timeoutMs / 1000)
      const createId = randomUUID()
      const { atCreate, inProfile } = splitVars(input.env ?? {}, os)
      const idleS = input.pauseWhenIdle && os !== 'macos' ? idlePauseS(input.timeoutMs) : IDLE_PAUSE_S
      const start = (pause: { autoSuspendAfterSeconds?: number }) =>
        lifecycle(credentials)<Operation>('POST', '/machines', {
          body: {
            name: `lunal-${input.sandboxId.toLowerCase()}`,
            // A snapshot keeps the size it was saved at.
            ...(input.snapshot
              ? { snapshotId: input.snapshot }
              : {
                  templateId: os ? OS_TEMPLATES[os] : input.template || TEMPLATE,
                  // The default size goes unnamed: the free plan refuses any size named, even this one.
                  ...(spec !== SIZES.small && { vcpus: spec.cpus, memMiB: spec.memoryGB * 1024 }),
                }),
            // A Mac is leased whole for at least a day: Instabox asks to agree to that.
            ...(os === 'macos' && { acceptMinimumLease: true }),
            ...(Object.keys(atCreate).length > 0 && { env: atCreate }),
            ...pause,
            metadata: { ...input.labels, [CREATE_LABEL]: createId },
            // One with a fixed lifetime is deleted at its end; one that pauses, or a Mac, lives until Lunal deletes it.
            ...(!input.pauseWhenIdle && !os && lifetimeS <= 86_400 && { deleteAfterSeconds: Math.max(60, lifetimeS) }),
          },
          timeoutMs: 60_000,
        })
      let operation: Operation | undefined
      let externalId: string | undefined
      try {
        operation = await start(idleS === IDLE_PAUSE_S ? {} : { autoSuspendAfterSeconds: idleS }).catch((error: unknown) => {
          // The free plan's idle pause is fixed. (A size over the plan has the same code: asked again, it's refused again.)
          if (idleS === IDLE_PAUSE_S || !(error instanceof ProviderHttpError) || error.code !== 'spec_not_allowed') throw error
          return start({})
        })
        externalId = operation.machineId
        const done = await settle(credentials, operation, os === 'macos' ? MAC_READY_TIMEOUT_MS : READY_TIMEOUT_MS)
        externalId = done.machineId ?? externalId
        if (!externalId) throw new Error('Instabox made no sandbox.')
        // A snapshot, or a template saved from a sandbox, may hold another's variables.
        const mayHoldVars = os !== 'macos' && (input.snapshot || (!os && input.template && input.template !== TEMPLATE))
        if (Object.keys(inProfile).length || mayHoldVars) await writeProfileVars(credentials, externalId, inProfile)
      } catch (error) {
        // A create that was refused made nothing; one whose answer was lost may have.
        const refused = !operation && (!isPassing(error) || (error instanceof ProviderHttpError && error.status === 429))
        if (!refused) await cleanUpCreate(credentials, createId, externalId)
        throw error
      }
      return { externalId, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await getMachine(credentials, externalId)).state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // One paused for idleness wakes on it.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const result = await api(credentials)<{ exitCode: number; stdout?: string; stderr?: string; truncated?: boolean }>(
        'POST',
        `${machinePath(externalId)}/exec`,
        {
          body: {
            cmd: input.command,
            cwd: input.cwd,
            envs: input.env,
            timeoutSeconds: Math.min(MAX_EXEC_S, Math.max(1, Math.ceil(input.timeoutMs / 1000))),
          },
          timeoutMs: input.timeoutMs + 30_000,
        },
      )
      return {
        exitCode: result.exitCode,
        ...outputsOf(result),
      }
    }),

  // Publishing a port that's published keeps its URL.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const { url } = await api(credentials)<{ url: string }>('POST', `${machinePath(externalId)}/ports`, {
        body: { port, name: 'Lunal', access: 'public' },
      })
      return { url }
    }),

  // Instabox pauses a full idle period after the lease ends, so the lease is that much shorter than the time asked for.
  // One being paused, stopped or started refuses the lease, sometimes while it says it's running: then it's looked at again.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      let state: MachineStatus | undefined
      const hold = async () => {
        const machine = await ensureRunning(credentials, externalId)
        state = machine.state
        const idleS = machine.autoSuspendAfterSeconds ?? IDLE_PAUSE_S
        // One that's never paused, as a Mac, has nothing to hold off.
        if (machine.suspendable === false || idleS === 0) return
        const ttlSeconds = Math.min(3600, Math.max(30, Math.ceil(timeoutMs / 1000) - idleS))
        await api(credentials)('PUT', `${machinePath(externalId)}/activity-leases/${LEASE}`, { body: { ttlSeconds } })
      }
      const willRun = () => state !== 'error' && state !== 'deleting' && state !== 'deleted'
      await retryWhile((error) => isBusy(error) || (isBetweenStates(error) && willRun()), hold)
    }),

  // Only the personal key that made a machine may: a workspace's key gets a 403, which doesn't make it a bad key.
  screenLink: (credentials, externalId, ttlMs) =>
    call(async () => {
      try {
        const link = await api(credentials)<{ url: string }>('POST', `${machinePath(externalId)}/desktop/stream`, {
          body: { viewOnly: false, ttlSeconds: Math.min(86_400, Math.max(60, Math.round(ttlMs / 1000))) },
        })
        return link.url
      } catch (error) {
        if (error instanceof ProviderHttpError && error.code === 'permission_denied') return null
        throw error
      }
    }),

  endScreenLinks: (credentials, externalId) =>
    call(async () => {
      await api(credentials)('DELETE', `${machinePath(externalId)}/desktop/stream`)
    }),

  // Saved stopped: quick, and doesn't depend on live snapshots. Memory isn't saved either way.
  snapshot: (credentials, externalId, name) =>
    call(async () => {
      let machine = await getMachine(credentials, externalId)
      // A paused one is woken first, so writes it hadn't flushed are kept.
      if (machine.state === 'suspended' || machine.state === 'suspending') await transition(credentials, externalId, 'resume')
      if (machine.state !== 'stopped' && machine.state !== 'stopping') await transition(credentials, externalId, 'stop')
      const deadline = Date.now() + READY_TIMEOUT_MS
      for (;;) {
        machine = await getMachine(credentials, externalId)
        if (machine.state === 'stopped' && machine.storage?.synced !== false && !machine.operationId) break
        if (Date.now() > deadline) throw Object.assign(new Error('Instabox took too long to save the sandbox.'), { name: 'TimeoutError' })
        await new Promise((resolve) => setTimeout(resolve, 2_000))
      }
      // 1-128 of letters, digits, '.', '_' or '-', from a letter or digit; unique in the workspace.
      const base =
        name
          .replace(/[^A-Za-z0-9._-]+/g, '-')
          .replace(/^[^A-Za-z0-9]+/, '')
          .slice(0, 110) || 'lunal'
      const snapshot = await lifecycle(credentials)<Snapshot>('POST', `${machinePath(externalId)}/snapshots`, {
        body: { name: `${base}-${Date.now().toString(36)}` },
        timeoutMs: 10 * 60_000,
      })
      try {
        await snapshotReady(credentials, snapshot)
      } catch (error) {
        // The caller never learns its id, so it would be left behind.
        await removeSnapshot(credentials, snapshot.id).catch(() => {})
        throw error
      }
      return snapshot.id
    }),

  deleteSnapshot: (credentials, snapshotId) => call(() => removeSnapshot(credentials, snapshotId)),

  destroy: (credentials, externalId) => call(() => removeMachine(credentials, externalId)),
}
