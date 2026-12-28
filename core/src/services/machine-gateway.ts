import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  CloseCode,
  HEARTBEAT_MS,
  HELLO_TIMEOUT_MS,
  WORKER_PATH,
  WORKER_PROTOCOL_VERSION,
  type WorkerCoreMessage,
  type WorkerErrorCode,
  type WorkerJobName,
  type WorkerJobs,
} from '@lunal/shared'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { env } from '../config/env.js'
import { parseMachineToken, sameHash } from '../lib/machine-token.js'
import { prisma } from '../lib/prisma.js'

/*
 * Where self-hosted workers connect (see shared/src/worker-protocol.ts). The
 * worker on a user's own machine dials in with its token, and from then on
 * core sends it container jobs over that socket. One connection per machine: a
 * new one replaces the old. As with daemons, connections live in this
 * process's memory.
 */

const SILENCE_LIMIT_MS = HEARTBEAT_MS * 3
const SEEN_EVERY_MS = 60_000
/** Away longer than this, a machine was off: its sandboxes weren't unused by choice. */
const LONG_AWAY_MS = 60 * 60_000
/** Job results are small, but an exec's output can be 1 MB each of stdout and stderr. */
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024
const ACTIVE = { in: ['STARTING', 'RUNNING', 'STOPPED'] as ('STARTING' | 'RUNNING' | 'STOPPED')[] }

/** The machine's worker isn't connected. */
export class MachineOfflineError extends Error {
  override readonly name = 'MachineOfflineError'
  constructor() {
    super('The machine is offline.')
  }
}

/** The worker ran the job and it failed, or it didn't answer in time. */
export class MachineJobError extends Error {
  override readonly name = 'MachineJobError'
  constructor(
    readonly code: WorkerErrorCode,
    message: string,
  ) {
    super(message)
  }
}

interface Pending {
  name: WorkerJobName
  resolve(result: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface MachineConnection {
  machineId: string
  tokenHash: string
  socket: WebSocket
  lastSeenAt: number
  /** When `lastSeenAt` was last written to the database. */
  savedAt: number
  pending: Map<string, Pending>
}

const connections = new Map<string, MachineConnection>()
/** Deadlines set while a machine's worker was away: machine → container → when (ms). Sent when it's back. */
const deadlines = new Map<string, Map<string, number>>()
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })

/** What a machine says it has. Comes from outside: checked before it's stored. */
export const machineFacts = z.object({
  hostname: z.string().trim().min(1).max(60),
  cpus: z.number().int().min(1).max(4096),
  memoryGB: z.number().int().min(1).max(65_536),
})
const helloMessage = z.object({
  type: z.literal('hello'),
  token: z.string().max(256),
  protocol: z.number(),
  version: z.string().max(40),
  machine: machineFacts,
  containers: z.array(z.string().max(64)).max(10_000),
})
const workerMessage = z.union([
  z.object({ type: z.literal('ping'), at: z.number() }),
  z.object({ type: z.literal('response'), id: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({
    type: z.literal('response'),
    id: z.string(),
    ok: z.literal(false),
    error: z.object({
      code: z.enum(['invalid_request', 'not_found', 'timeout', 'unavailable', 'unknown']).catch('unknown'),
      message: z.string().transform((text) => text.slice(0, 2000)),
    }),
  }),
])

/** What each job answers. From the machine, so checked like the rest. */
const jobResults = {
  create: z.object({ externalId: z.string().max(80) }),
  state: z.object({ state: z.enum(['RUNNING', 'STOPPED', 'TERMINATED']) }),
  exec: z.object({ exitCode: z.number().int(), stdout: z.string(), stderr: z.string() }),
  keepAwake: z.object({}),
  destroy: z.object({}),
} satisfies { [J in WorkerJobName]: z.ZodType<WorkerJobs[J]['result']> }

const parse = (data: unknown): unknown => {
  try {
    return JSON.parse(String(data))
  } catch {
    return null
  }
}

const send = (socket: WebSocket, message: WorkerCoreMessage) => socket.send(JSON.stringify(message))

/** Takes worker WebSocket upgrades. Returns false for any other path. */
export const handleWorkerUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  if (new URL(req.url ?? '/', 'http://core').pathname !== WORKER_PATH) return false
  wss.handleUpgrade(req, socket, head, accept)
  return true
}

const accept = (socket: WebSocket) => {
  let connection: MachineConnection | null = null
  let greeting = false
  const helloTimer = setTimeout(() => socket.close(CloseCode.HelloTimeout, 'no hello'), HELLO_TIMEOUT_MS)

  socket.on('message', (data, isBinary) => {
    if (isBinary) return
    const raw = parse(data)
    if (!connection) {
      const hello = helloMessage.safeParse(raw)
      if (!hello.success || greeting) return
      greeting = true
      clearTimeout(helloTimer)
      greet(socket, hello.data).then(
        (accepted) => void (connection = accepted),
        (error: unknown) => {
          console.error('[machine] hello failed', error)
          socket.close(1011, 'server error')
        },
      )
      return
    }
    const message = workerMessage.safeParse(raw)
    if (!message.success) return
    connection.lastSeenAt = Date.now()
    if (message.data.type === 'ping') return send(socket, { type: 'pong', at: message.data.at })
    const pending = connection.pending.get(message.data.id)
    if (!pending) return
    connection.pending.delete(message.data.id)
    clearTimeout(pending.timer)
    if (message.data.ok) {
      const result = jobResults[pending.name].safeParse(message.data.result)
      if (result.success) pending.resolve(result.data)
      else pending.reject(new MachineJobError('unknown', `The machine’s answer to ${pending.name} made no sense.`))
    } else pending.reject(new MachineJobError(message.data.error.code, message.data.error.message))
  })

  socket.on('close', () => {
    clearTimeout(helloTimer)
    if (!connection) return
    for (const pending of connection.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new MachineOfflineError())
    }
    connection.pending.clear()
    if (connections.get(connection.machineId) !== connection) return
    connections.delete(connection.machineId)
    console.log('[machine] disconnected', connection.machineId)
    void seen(connection).catch(() => {})
  })

  socket.on('error', () => socket.terminate())
}

/** Writes down that the machine is there. False when its token no longer counts: removed, or paired again. */
const seen = async ({ machineId, tokenHash }: Pick<MachineConnection, 'machineId' | 'tokenHash'>, data: object = {}) => {
  const { count } = await prisma.machine.updateMany({ where: { id: machineId, tokenHash }, data: { ...data, lastSeenAt: new Date() } })
  return count > 0
}

/** Workers being checked, each with whether its token was retired meanwhile (disconnectMachine). */
const greetings = new Set<{ machineId: string; retired: boolean }>()

/** Checks a hello and registers the worker. Null when it was turned away (the socket is closed). */
const greet = async (socket: WebSocket, hello: z.infer<typeof helloMessage>) => {
  const token = parseMachineToken(hello.token)
  const greeting = { machineId: token?.machineId ?? '', retired: false }
  greetings.add(greeting)
  try {
    return await register(socket, hello, token, greeting)
  } finally {
    greetings.delete(greeting)
  }
}

const register = async (
  socket: WebSocket,
  hello: z.infer<typeof helloMessage>,
  token: ReturnType<typeof parseMachineToken>,
  greeting: { retired: boolean },
) => {
  const refuse = (code: number, reason: string) => {
    socket.close(code, reason)
    return null
  }
  const machine = token && (await prisma.machine.findUnique({ where: { id: token.machineId } }))
  if (!token || !machine || !sameHash(machine.tokenHash, token.hash)) return refuse(CloseCode.Unauthorized, 'unknown machine')
  if (hello.protocol !== WORKER_PROTOCOL_VERSION) {
    return refuse(CloseCode.UnsupportedProtocol, `protocol ${hello.protocol} is not supported`)
  }

  const { credentialId } = machine
  const live = hello.containers.length
    ? await prisma.sandbox.findMany({ where: { id: { in: hello.containers }, credentialId, status: ACTIVE }, select: { id: true } })
    : []
  const liveIds = new Set(live.map((sandbox) => sandbox.id))
  // Before it counts as online, so the sweep for unused sandboxes never sees the old times.
  if (Date.now() - machine.lastSeenAt.getTime() > LONG_AWAY_MS) {
    await prisma.sandbox.updateMany({ where: { credentialId, status: ACTIVE }, data: { lastActiveAt: new Date() } })
  }
  const connection: MachineConnection = {
    machineId: machine.id,
    tokenHash: token.hash,
    socket,
    lastSeenAt: Date.now(),
    savedAt: Date.now(),
    pending: new Map(),
  }
  // Last, and by token: one retired while the database answered is turned away here. `retired` is for
  // one retired after that answer and before this line. Nothing below waits, so none slips in later.
  if (!(await seen(connection, { ...hello.machine, workerVersion: hello.version })) || greeting.retired)
    return refuse(CloseCode.Unauthorized, 'unknown machine')
  if (socket.readyState !== socket.OPEN) return null

  const waiting = [...(deadlines.get(machine.id) ?? [])].map(([name, at]) => [name, Math.max(0, at - Date.now())] as const)
  // Before it's registered: if this throws, the machine isn't left online with a dead socket.
  send(socket, {
    type: 'welcome',
    machineId: machine.id,
    image: env.SANDBOX_IMAGE,
    heartbeatMs: HEARTBEAT_MS,
    remove: hello.containers.filter((id) => !liveIds.has(id)),
    deadlines: Object.fromEntries(waiting),
  })
  deadlines.delete(machine.id)
  const previous = connections.get(machine.id)
  connections.set(machine.id, connection)
  previous?.socket.close(CloseCode.Replaced, 'another worker connected')
  console.log('[machine] connected', machine.id, `v${hello.version}`)
  return connection
}

export const isMachineOnline = (machineId: string) => connections.has(machineId)

/** Runs a job on the machine. Rejects with MachineOfflineError when it isn't connected, MachineJobError when the job fails or times out. */
export const callMachine = <J extends WorkerJobName>(
  machineId: string,
  name: J,
  params: WorkerJobs[J]['params'],
  timeoutMs: number,
): Promise<WorkerJobs[J]['result']> => {
  const connection = connections.get(machineId)
  if (!connection) return Promise.reject(new MachineOfflineError())
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      connection.pending.delete(id)
      reject(new MachineJobError('timeout', `The machine didn’t finish ${name} in time.`))
    }, timeoutMs)
    connection.pending.set(id, { name, resolve: resolve as (result: unknown) => void, reject, timer })
    try {
      send(connection.socket, { type: 'job', id, name, params })
    } catch {
      connection.pending.delete(id)
      clearTimeout(timer)
      reject(new MachineOfflineError())
    }
  })
}

/** Keeps a container's deadline for when its machine's worker is back: the container runs on without it. */
export const rememberDeadline = (machineId: string, externalId: string, timeoutMs: number) => {
  const waiting = deadlines.get(machineId) ?? new Map<string, number>()
  waiting.set(externalId, Date.now() + timeoutMs)
  deadlines.set(machineId, waiting)
}

/** Drops the machine's worker for good, connected or about to be: its token was retired (removed, or paired again). Call it once that's saved. */
export const disconnectMachine = (machineId: string, reason: string) => {
  for (const greeting of greetings) if (greeting.machineId === machineId) greeting.retired = true
  connections.get(machineId)?.socket.close(CloseCode.Unauthorized, reason)
}

/** Closes every worker's connection so they reconnect to the next instance. For shutdown. */
export const closeMachineConnections = () => {
  for (const connection of connections.values()) connection.socket.close(1001, 'core restarting')
}

setInterval(() => {
  const now = Date.now()
  for (const connection of connections.values()) {
    if (now - connection.lastSeenAt > SILENCE_LIMIT_MS) {
      console.warn('[machine] silent, dropping', connection.machineId)
      connection.socket.terminate()
    } else if (now - connection.savedAt > SEEN_EVERY_MS) {
      connection.savedAt = now
      seen(connection).then(
        (known) => !known && connection.socket.close(CloseCode.Unauthorized, 'machine removed'),
        () => {},
      )
    }
  }
}, HEARTBEAT_MS).unref()
