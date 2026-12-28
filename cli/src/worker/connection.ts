import type { MachineFacts, WorkerCoreMessage, WorkerMessage, WorkerWelcome } from '@lunal/shared'
import WebSocket from 'ws'
import { VERSION } from './config.js'
import { isImage, JobError } from './jobs.js'

/*
 * The worker's one link to core. Says hello, does the jobs core sends, keeps
 * the link alive with pings, and reconnects with backoff until core closes it
 * for good or `stop` is called.
 */

// Copies of @lunal/shared's, which isn't published. A test compares them.
export const WORKER_PROTOCOL_VERSION = 1
export const WORKER_PATH = '/api/worker'
export const HEARTBEAT_MS = 15_000
export const HELLO_TIMEOUT_MS = 10_000
/** Core doesn't take this machine's token: it was removed, or paired again elsewhere. */
export const UNAUTHORIZED = 4001
/** Close codes after which reconnecting wouldn't help, and what to tell the user. */
export const FINAL_CLOSES: Record<number, string> = {
  [UNAUTHORIZED]:
    'Lunal no longer knows this machine: it was removed, or paired again. To use it, pair it again from Settings → Sandboxes.\n' +
    'If it still has containers, `npx lunal-cli@latest worker remove` deletes them.',
  4002: 'This version of lunal-cli is too old for Lunal. Run `npx lunal-cli@latest worker start` instead (with --service if it runs in the background).',
  4003: 'Another worker connected as this machine, so this one stopped.',
}

const RETRY_FIRST_MS = 500
const RETRY_MAX_MS = 30_000
/** A link that lasts this long resets the delay to the first. */
const STABLE_MS = 30_000
/** Heartbeats without a pong before the link counts as dead. */
const SILENT_HEARTBEATS = 3
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024

interface Options {
  /** Core's address. */
  url: string
  token: string
  facts: MachineFacts
  runner: {
    run(name: unknown, params: unknown): Promise<unknown>
    connected(image: string, remove: string[], deadlines: Record<string, number>): Promise<void>
    disconnected(): void
  }
  /** The sandbox ids of this machine's containers. */
  listContainers(): Promise<string[]>
  log(message: string): void
}

export class Connection {
  connected = false
  private stopped = false
  private socket: WebSocket | null = null
  private attempt = 0
  /** The last trouble logged, so a long outage is one line. */
  private trouble = ''
  private readonly whenStopped: Promise<null>
  private endRun!: () => void

  constructor(private readonly options: Options) {
    this.whenStopped = new Promise((resolve) => (this.endRun = () => resolve(null)))
  }

  /** Stays connected. Resolves with core's close code when it's for good, or null once stopped. */
  run(): Promise<number | null> {
    return Promise.race([this.keepConnected(), this.whenStopped])
  }

  stop() {
    this.stopped = true
    this.connected = false
    this.socket?.close(1000, 'worker stopping')
    this.endRun()
  }

  private async keepConnected() {
    while (!this.stopped) {
      const code = await this.session()
      if (this.stopped) break
      const final = FINAL_CLOSES[code]
      if (final) {
        this.options.log(final)
        return code
      }
      const ceiling = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.attempt++)
      // Jitter, so workers don't all come back at once after a core restart.
      await new Promise((resolve) => setTimeout(resolve, ceiling / 2 + Math.random() * (ceiling / 2)))
    }
    return null
  }

  private warn(trouble: string) {
    if (trouble === this.trouble) return
    this.trouble = trouble
    this.options.log(`${trouble} Trying again…`)
  }

  /** One connection, from dialing to its close code. */
  private async session(): Promise<number> {
    const { url, token, facts, runner, listContainers } = this.options
    let containers: string[]
    try {
      // First: core takes a container that isn't in the hello for one that's gone.
      containers = await listContainers()
    } catch (error) {
      this.warn(messageOf(error))
      return 0
    }
    if (this.stopped) return 0

    const socket = new WebSocket(`${url.replace(/^http/, 'ws')}${WORKER_PATH}`, {
      handshakeTimeout: HELLO_TIMEOUT_MS,
      maxPayload: MAX_MESSAGE_BYTES,
    })
    this.socket = socket
    const send = (message: WorkerMessage) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    let welcomed = false
    let heartbeat: NodeJS.Timeout | undefined
    let stable: NodeJS.Timeout | undefined
    let helloTimer: NodeJS.Timeout | undefined
    let heardAt = Date.now()

    const onWelcome = (message: WorkerWelcome) => {
      if (welcomed) return
      if (!isWelcome(message)) {
        this.warn('Lunal sent something this version didn’t understand.')
        return socket.terminate()
      }
      welcomed = true
      this.connected = true
      this.trouble = ''
      clearTimeout(helloTimer)
      this.options.log('Connected. This machine is ready for tasks.')
      stable = setTimeout(() => (this.attempt = 0), STABLE_MS)
      const interval = message.heartbeatMs || HEARTBEAT_MS
      heartbeat = setInterval(() => {
        if (Date.now() - heardAt > interval * SILENT_HEARTBEATS) return socket.terminate()
        send({ type: 'ping', at: Date.now() })
      }, interval)
      const remove = message.remove.filter((id) => containers.includes(id))
      runner.connected(message.image, remove, message.deadlines).catch((error: unknown) => this.options.log(messageOf(error)))
    }

    const onJob = async (id: string, name: unknown, params: unknown) => {
      try {
        send({ type: 'response', id, ok: true, result: await runner.run(name, params) })
      } catch (error) {
        const code = error instanceof JobError ? error.code : 'unknown'
        send({ type: 'response', id, ok: false, error: { code, message: messageOf(error) } })
      }
    }

    return new Promise((resolve) => {
      let failure = ''
      socket.on('open', () => {
        helloTimer = setTimeout(() => socket.terminate(), HELLO_TIMEOUT_MS)
        send({ type: 'hello', token, protocol: WORKER_PROTOCOL_VERSION, version: VERSION, machine: facts, containers })
      })
      socket.on('message', (data, isBinary) => {
        const message = isBinary ? null : parse(String(data))
        if (!message) return
        heardAt = Date.now()
        if (message.type === 'welcome') onWelcome(message)
        else if (message.type === 'job' && welcomed && typeof message.id === 'string') void onJob(message.id, message.name, message.params)
      })
      // `close` always follows.
      socket.on('error', (error) => (failure = error.message))
      socket.on('close', (code) => {
        clearTimeout(helloTimer)
        clearTimeout(stable)
        clearInterval(heartbeat)
        this.connected = false
        if (welcomed) runner.disconnected()
        if (!this.stopped && !FINAL_CLOSES[code]) {
          this.warn(welcomed ? 'Lost the connection to Lunal. Containers keep running.' : `Can’t reach Lunal${failure && ` (${failure})`}.`)
        }
        resolve(code)
      })
    })
  }
}

const parse = (text: string): WorkerCoreMessage | null => {
  try {
    const message = JSON.parse(text) as WorkerCoreMessage | null
    return typeof message === 'object' ? message : null
  } catch {
    return null
  }
}

const isWelcome = ({ image, remove, deadlines }: WorkerWelcome) =>
  isImage(image) &&
  Array.isArray(remove) &&
  typeof deadlines === 'object' &&
  deadlines !== null &&
  Object.values(deadlines).every((ms) => typeof ms === 'number')

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
