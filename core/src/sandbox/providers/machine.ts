import type { WorkerJobName, WorkerJobs } from '@lunal/shared'
import { env } from '../../config/env.js'
import { prisma } from '../../lib/prisma.js'
import { daemonStatus } from '../../services/daemon-gateway.js'
import { callMachine, isMachineOnline, MachineJobError, MachineOfflineError, rememberDeadline } from '../../services/machine-gateway.js'
import { MACHINE_SPECS, ProviderError, sizeOptions, type Credentials, type ProviderErrorKind, type SandboxProvider } from '../types.js'
import { withProviderErrors } from '../util.js'

/*
 * A machine the user owns: its worker (`lunal-cli worker`) runs each sandbox in
 * a Docker container from our image. Its "credentials" are only the machine's
 * id, set when it was paired (machine-service.ts); the worker's connection is
 * what lets core in (machine-gateway.ts).
 *
 * A machine can be off, which says nothing about its containers: that's the
 * `offline` error, never an ended sandbox. Containers are named after our
 * sandbox id, so one can be told apart by its daemon even without the worker.
 */

const ID = 'machine'
/** The first create may wait for the image to download. */
const CREATE_TIMEOUT_MS = 20 * 60_000
const JOB_TIMEOUT_MS = 60_000
const EXEC_MARGIN_MS = 15_000

const containerName = (sandboxId: string) => `lunal-${sandboxId}`
const sandboxIdOf = (externalId: string) => externalId.slice('lunal-'.length)

const classify = (error: unknown): ProviderErrorKind | undefined => (error instanceof MachineJobError ? error.code : undefined)

const offline = (cause?: unknown) =>
  new ProviderError('offline', 'Your machine is offline. Start the worker on it (lunal-cli worker start), then try again.', ID, cause)

const run = <J extends WorkerJobName>(credentials: Credentials, name: J, params: WorkerJobs[J]['params'], timeoutMs = JOB_TIMEOUT_MS) =>
  withProviderErrors(ID, classify, () =>
    callMachine(credentials.machineId!, name, params, timeoutMs).catch((error: unknown) => {
      throw error instanceof MachineOfflineError ? offline(error) : error
    }),
  )

const online = (credentials: Credentials) => isMachineOnline(credentials.machineId!)

/** The worker is away, but this sandbox runs on: its daemon is connected by itself. */
const runsWithoutWorker = (credentials: Credentials, externalId: string) =>
  !online(credentials) && daemonStatus(sandboxIdOf(externalId)).connected

const requireOnline = async (credentials: Credentials) => {
  if (!online(credentials)) throw offline()
}

const specsOf = (credentials: Credentials) =>
  prisma.machine.findUnique({ where: { id: credentials.machineId! }, select: { cpus: true, memoryGB: true } })

export const machineProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Your own machine',
    description: 'Run tasks in Docker on a Linux machine you own. It connects out, so no ports to open.',
    website: 'https://github.com/lunal-cloud/lunal#your-own-machine',
    keysUrl: '',
    connect: 'pairing',
    fields: [],
    primaryField: '',
    templateLabel: 'Container image',
    defaultTemplate: env.SANDBOX_IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions(),
  },

  online,
  clampsSize: true,
  verify: requireOnline,
  preflight: requireOnline,

  sizeLimits: async (credentials) => {
    const machine = await specsOf(credentials)
    return { maxCpus: machine?.cpus ?? null, maxMemoryGB: machine?.memoryGB ?? null, source: 'Machine' }
  },

  create: async (credentials, input) => {
    const want = MACHINE_SPECS[input.size ?? 'small']
    // Never more than it has: Docker refuses more CPUs, and the machine may have been paired again on a smaller one.
    const machine = await specsOf(credentials)
    try {
      const { externalId } = await run(
        credentials,
        'create',
        {
          sandboxId: input.sandboxId,
          image: input.template || env.SANDBOX_IMAGE,
          cpus: Math.min(want.cpus, machine?.cpus ?? want.cpus),
          memoryGB: Math.min(want.memoryGB, machine?.memoryGB ?? want.memoryGB),
          env: input.env ?? {},
          timeoutMs: input.timeoutMs,
          onIdle: input.pauseWhenIdle ? 'stop' : 'remove',
        },
        CREATE_TIMEOUT_MS,
      )
      return { externalId, state: 'RUNNING' }
    } catch (error) {
      // The worker may still be at it (a slow download): it removes the container once made.
      void run(credentials, 'destroy', { externalId: containerName(input.sandboxId) }).catch(() => {})
      throw error
    }
  },

  getState: async (credentials, externalId) =>
    runsWithoutWorker(credentials, externalId) ? 'RUNNING' : (await run(credentials, 'state', { externalId })).state,

  exec: (credentials, externalId, input) => run(credentials, 'exec', { externalId, ...input }, input.timeoutMs + EXEC_MARGIN_MS),

  keepAwake: async (credentials, externalId, timeoutMs) => {
    if (runsWithoutWorker(credentials, externalId)) return rememberDeadline(credentials.machineId!, externalId, timeoutMs)
    await run(credentials, 'keepAwake', { externalId, timeoutMs })
  },

  // Off, it can't be removed now: the worker is told to once it's back (greet in machine-gateway.ts).
  destroy: async (credentials, externalId) => {
    await run(credentials, 'destroy', { externalId }).catch((error: unknown) => {
      if (!(error instanceof ProviderError && error.kind === 'offline')) throw error
    })
  },
}
