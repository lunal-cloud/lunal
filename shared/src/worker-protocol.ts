/*
 * How core and a self-hosted worker talk. The worker (`lunal-cli worker`) runs
 * on a machine the user owns and dials out to core over one WebSocket; core
 * never connects to the machine.
 *
 *   worker ── hello ──▶ core       token, protocol, the machine, its containers
 *   worker ◀── welcome ── core     the image to have, containers to remove, deadlines
 *   worker ── ping ──▶ core        every heartbeatMs; core answers pong
 *   worker ◀── job ── core         one of WorkerJobs, by id
 *   worker ── response ──▶ core    its result or error, same id
 *
 * Over HTTP, it trades its code for a token (POST /worker/pair), checks that
 * token (GET /worker/check) and retires it when unpaired (DELETE /worker/token).
 *
 * The jobs are all there is: core can't run anything on the machine itself.
 * Close codes are the daemon's (CloseCode in daemon-protocol.ts). The daemon
 * in each container connects to core on its own, as on every provider.
 *
 * lunal-cli takes only types from here (it's published without this package)
 * and keeps its own copy of the constants, which a test compares.
 */

/** Bumped on breaking changes. */
export const WORKER_PROTOCOL_VERSION = 1

/** The WebSocket path on core that workers connect to. */
export const WORKER_PATH = '/api/worker'

/** What the machine has. Memory is rounded up: a 16 GB machine reports a little less. */
export interface MachineFacts {
  hostname: string
  cpus: number
  memoryGB: number
}

/** Every job, with its params and result. `externalId` is the container's name, `lunal-<sandbox id>`. */
export interface WorkerJobs {
  create: {
    params: {
      sandboxId: string
      image: string
      cpus: number
      memoryGB: number
      env: Record<string, string>
      /** How long it may go without a `keepAwake`. */
      timeoutMs: number
      /** What happens then: stopped with its disk kept, or removed. */
      onIdle: 'stop' | 'remove'
    }
    result: { externalId: string }
  }
  state: { params: { externalId: string }; result: { state: 'RUNNING' | 'STOPPED' | 'TERMINATED' } }
  /** Starts the container first if it's stopped. */
  exec: {
    params: { externalId: string; command: string; cwd?: string; env?: Record<string, string>; timeoutMs: number }
    result: { exitCode: number; stdout: string; stderr: string }
  }
  /** Starts the container if it's stopped, and moves its deadline to `timeoutMs` from now. */
  keepAwake: { params: { externalId: string; timeoutMs: number }; result: Record<string, never> }
  /** Succeeds if it's already gone. */
  destroy: { params: { externalId: string }; result: Record<string, never> }
}

export type WorkerJobName = keyof WorkerJobs
export type WorkerErrorCode = 'invalid_request' | 'not_found' | 'timeout' | 'unavailable' | 'unknown'

export interface WorkerHello {
  type: 'hello'
  token: string
  protocol: number
  version: string
  machine: MachineFacts
  /** The sandbox ids of this machine's containers. */
  containers: string[]
}
export type WorkerResponse =
  | { type: 'response'; id: string; ok: true; result: unknown }
  | { type: 'response'; id: string; ok: false; error: { code: WorkerErrorCode; message: string } }
export type WorkerMessage = WorkerHello | WorkerResponse | { type: 'ping'; at: number }

export interface WorkerWelcome {
  type: 'welcome'
  machineId: string
  /** The sandbox image, to have ready before the first task. */
  image: string
  heartbeatMs: number
  /** Sandbox ids, of those in `hello`, that have ended: their containers can go. */
  remove: string[]
  /** Deadlines set while the worker was away: container name → ms from now. */
  deadlines: Record<string, number>
}
export type WorkerCoreMessage =
  | WorkerWelcome
  | { type: 'pong'; at: number }
  | { type: 'job'; id: string; name: WorkerJobName; params: unknown }
