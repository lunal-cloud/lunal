import { APIError, Sandbox, Snapshot } from '@vercel/sandbox'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { execFile } from 'node:child_process'
import { daemonManifest } from '../../services/daemon-binary.js'
import { DEFAULT_RUNTIME, VERCEL_REGIONS, vercelRegion, vercelSource } from './vercel-source.js'
import { env } from '../../config/env.js'
import { sizeOptions, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

const ID = 'vercel'
const compress = promisify(gzip)
const daemonDir = new URL('../../../../daemon/', import.meta.url)
const localDaemon = new URL('dist/lunal-daemon-linux-x64', daemonDir)
let building: Promise<unknown> | undefined

async function prepareDaemon() {
  if ((await daemonManifest())?.sha256['linux-x64']) return
  try {
    const binary = await readFile(localDaemon).catch(async (error) => {
      if (error.code !== 'ENOENT' || env.NODE_ENV !== 'development') throw error
      building ??= promisify(execFile)('pnpm', ['run', 'compile:linux-x64'], { cwd: daemonDir }).finally(() => {
        building = undefined
      })
      await building
      return readFile(localDaemon)
    })
    return await compress(binary, { level: 1 })
  } catch (cause) {
    throw new Error('Vercel needs the Linux x64 daemon. Publish it to R2 or run pnpm --filter daemon compile:linux-x64.', { cause })
  }
}

/** Vercel's cap on a single session; longer requests are clamped. */
const MAX_TIMEOUT_MS = 5 * 60 * 60_000

const classify = (error: unknown) => (error instanceof APIError ? statusToKind(error.response.status) : undefined)

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const auth = (credentials: Credentials) => ({
  token: credentials.token,
  teamId: credentials.teamId,
  projectId: credentials.projectId,
})

const toState = (status: string): SandboxState => {
  switch (status) {
    case 'pending':
      return 'STARTING'
    case 'running':
      return 'RUNNING'
    case 'stopping':
    case 'stopped':
    case 'snapshotting':
      return 'STOPPED'
    case 'failed':
    case 'aborted':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

const isNotFound = (error: unknown) => error instanceof APIError && error.response.status === 404

/** vCPUs by size: Vercel gives 2 GB of memory per vCPU, and up to 8 vCPUs. */
const VCPUS: Partial<Record<MachineSize, number>> = { xsmall: 1, small: 2, medium: 4, large: 8 }

/** Vercel sandboxes are addressed by name; `resume` restarts a stopped one. */
/** The largest sandbox on each Vercel plan (vercel.com/docs/sandbox/pricing). */
const PLAN_LIMITS: Record<string, { maxCpus: number; maxMemoryGB: number }> = {
  hobby: { maxCpus: 4, maxMemoryGB: 8 },
  pro: { maxCpus: 8, maxMemoryGB: 16 },
  enterprise: { maxCpus: 32, maxMemoryGB: 64 },
}

const get = (credentials: Credentials, externalId: string, resume = true) => Sandbox.get({ ...auth(credentials), name: externalId, resume })

export const vercelProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Vercel Sandbox',
    description: 'Firecracker microVMs on Vercel, with Node and Python runtimes and persistent sandboxes.',
    website: 'https://vercel.com/docs/vercel-sandbox',
    keysUrl: 'https://vercel.com/account/settings/tokens',
    fields: [
      { key: 'token', label: 'Access token', secret: true, required: true },
      { key: 'teamId', label: 'Team ID', secret: false, required: true, placeholder: 'team_…' },
      {
        key: 'projectId',
        label: 'Project ID',
        secret: false,
        required: true,
        placeholder: 'prj_…',
        help: 'Sandboxes are billed to this project.',
      },
      {
        key: 'region',
        label: 'Region',
        secret: false,
        required: false,
        options: VERCEL_REGIONS,
        help: 'The one nearest you keeps the desktop and terminal quick. Vercel’s prices vary a little by region.',
      },
    ],
    primaryField: 'token',
    templateLabel: 'Runtime or image',
    defaultTemplate: DEFAULT_RUNTIME,
    capabilities: { portsAtCreate: true, pauseWhenIdle: false, snapshots: true },
    sizes: sizeOptions((id) => {
      const vcpus = VCPUS[id]
      return vcpus ? { cpus: vcpus, memoryGB: vcpus * 2 } : 'Max 8 CPU'
    }),
  },

  // Vercel's API names the team's plan; each plan's largest sandbox is published.
  sizeLimits: async (credentials) => {
    const response = await fetch(`https://api.vercel.com/v2/teams/${encodeURIComponent(credentials.teamId!)}`, {
      headers: { authorization: `Bearer ${credentials.token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return { maxCpus: null, maxMemoryGB: null }
    const team = (await response.json()) as { billing?: { plan?: string } | null }
    return PLAN_LIMITS[team.billing?.plan ?? ''] ?? { maxCpus: null, maxMemoryGB: null }
  },

  verify: (credentials) =>
    call(async () => {
      await Sandbox.list({ ...auth(credentials), limit: 1 })
    }),

  create: (credentials, input) =>
    call(async () => {
      const source = vercelSource(input.template, input.snapshot)
      const content = source.runtime === DEFAULT_RUNTIME ? await prepareDaemon() : undefined
      const { snapshot } = input
      const snapshotRegions = snapshot
        ? await Snapshot.get({ ...auth(credentials), snapshotId: snapshot }).then(
            ({ regions }) => regions,
            () => undefined,
          )
        : undefined
      const region = vercelRegion(credentials.region, snapshotRegions)
      const sandbox = await Sandbox.create({
        ...auth(credentials),
        ...source,
        ...(region && { region }),
        ...(input.size && VCPUS[input.size] && { resources: { vcpus: VCPUS[input.size]! } }),
        // Our id makes the name unique within the project and traceable back to us.
        name: `lunal-${input.sandboxId}`,
        env: input.env,
        tags: input.labels,
        ports: input.ports,
        timeout: Math.min(input.timeoutMs, MAX_TIMEOUT_MS),
      })
      if (content) {
        try {
          await sandbox.writeFiles([{ path: '/tmp/lunal-daemon.gz', content }])
          const install = await sandbox.runCommand('bash', [
            '-ec',
            'mkdir -p "$HOME/.lunal/bin"; gzip -dc /tmp/lunal-daemon.gz > "$HOME/.lunal/bin/lunal-daemon"; chmod 755 "$HOME/.lunal/bin/lunal-daemon"; rm /tmp/lunal-daemon.gz',
          ])
          if (install.exitCode) throw new Error(await install.stderr())
        } catch (error) {
          // stop() would leave a persistent, untracked VM behind: delete it.
          await sandbox.delete().catch(() => {})
          throw error
        }
      }
      return { externalId: sandbox.name, state: toState(sandbox.status), template: source.runtime ?? source.image }
    }),

  snapshot: (credentials, externalId) =>
    call(async () => {
      // Kept until deleted: it backs every new task in the environment.
      const snapshot = await (await get(credentials, externalId)).snapshot({ expiration: 0 })
      return snapshot.snapshotId
    }),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await (await Snapshot.get({ ...auth(credentials), snapshotId })).delete()
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await get(credentials, externalId, false)).status)
      } catch (error) {
        if (isNotFound(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await get(credentials, externalId)
      const signal = AbortSignal.timeout(input.timeoutMs)
      const result = await sandbox.runCommand({
        cmd: 'bash',
        args: ['-lc', input.command],
        cwd: input.cwd,
        env: input.env,
        signal,
      })
      const [stdout, stderr] = await Promise.all([result.stdout({ signal }), result.stderr({ signal })])
      return { exitCode: result.exitCode, stdout: truncateOutput(stdout), stderr: truncateOutput(stderr) }
    }),

  getPreviewUrl: (credentials, externalId, port) =>
    call(async () => {
      const sandbox = await get(credentials, externalId)
      return { url: sandbox.domain(port) }
    }),

  // Only for ports opened when the sandbox was made: `domain` throws for any other.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const sandbox = await get(credentials, externalId)
      try {
        return { url: sandbox.domain(port) }
      } catch {
        return null
      }
    }),

  // Stops the session; the sandbox is persistent, so its filesystem is saved and the next call (`get` resumes) restores it.
  pause: (credentials, externalId) =>
    call(async () => {
      await (await get(credentials, externalId, false)).stop()
    }),

  // Keeps one alive while it's used (`get` resumes a stopped one).
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const sandbox = await get(credentials, externalId)
      const left = (sandbox.expiresAt?.getTime() ?? 0) - Date.now()
      // Only ever longer: Vercel can't shorten it, and stops at the plan's maximum.
      if (left < timeoutMs) await sandbox.extendTimeout(timeoutMs - Math.max(0, left))
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        const sandbox = await get(credentials, externalId, false)
        await sandbox.delete()
      } catch (error) {
        if (isNotFound(error)) return
        throw error
      }
    }),
}
