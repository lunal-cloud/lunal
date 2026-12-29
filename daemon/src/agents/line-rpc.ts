import type { Subprocess } from 'bun'
import { commandLine } from '../windows.ts'
import { StderrTail } from './driver.ts'

/*
 * JSON-RPC over a child process's stdin and stdout, one message per line: how
 * Codex's app-server and every ACP agent talk. Both sides call: we send
 * requests and notifications, and answer the agent's own requests (approvals,
 * questions) through `onRequest`.
 */

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

type Id = number | string

export interface LineRpcOptions {
  /** Codex leaves out "jsonrpc": "2.0"; ACP wants it. */
  jsonrpcField: boolean
  onNotification: (method: string, params: unknown) => void
  /** The agent's requests. Throw RpcError to answer with an error. */
  onRequest: (method: string, params: unknown) => Promise<unknown>
  /** The process ended (on its own or killed); `detail` is its last stderr. */
  onExit: (code: number | null, detail: string) => void
}

export class LineRpc {
  private nextId = 1
  private pending = new Map<Id, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private stderr = new StderrTail()
  private exited = false

  constructor(
    private proc: Subprocess<'pipe', 'pipe', 'pipe'>,
    private options: LineRpcOptions,
  ) {
    void this.read()
    void this.readStderr()
    void proc.exited.then((code) => {
      this.exited = true
      const error = new Error(`The agent stopped${this.stderr.last ? `: ${this.stderr.last}` : '.'}`)
      for (const entry of this.pending.values()) entry.reject(error)
      this.pending.clear()
      options.onExit(code, this.stderr.last)
    })
  }

  get alive() {
    return !this.exited
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.exited) return Promise.reject(new Error('The agent isn’t running.'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params?: unknown) {
    if (!this.exited) this.write({ method, params })
  }

  kill() {
    if (!this.exited) this.proc.kill()
  }

  private write(message: Record<string, unknown>) {
    const body = this.options.jsonrpcField ? { jsonrpc: '2.0', ...message } : message
    try {
      this.proc.stdin.write(`${JSON.stringify(body)}\n`)
      void this.proc.stdin.flush()
    } catch {
      // The process is going; its exit settles everything.
    }
  }

  private async read() {
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of this.proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true })
      let newline: number
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line) this.handle(line)
      }
    }
  }

  private async readStderr() {
    const decoder = new TextDecoder()
    for await (const chunk of this.proc.stderr) this.stderr.push(decoder.decode(chunk, { stream: true }))
  }

  private handle(line: string) {
    let message: { id?: Id; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }
    try {
      message = JSON.parse(line)
    } catch {
      // Agents sometimes print a stray line; not ours.
      return
    }
    // A line of valid JSON that isn't an object (null, a number, a list) isn't a message either.
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    if (message.method && message.id !== undefined && message.id !== null) {
      const id = message.id
      this.options.onRequest(message.method, message.params).then(
        (result) => this.write({ id, result: result ?? null }),
        (error: unknown) =>
          this.write({
            id,
            error:
              error instanceof RpcError
                ? { code: error.code, message: error.message, data: error.data }
                : { code: -32603, message: error instanceof Error ? error.message : String(error) },
          }),
      )
      return
    }
    if (message.method) {
      try {
        this.options.onNotification(message.method, message.params)
      } catch {
        // A notification we couldn't use isn't worth stopping for.
      }
      return
    }
    if (message.id === undefined || message.id === null) return
    const entry = this.pending.get(message.id)
    if (!entry) return
    this.pending.delete(message.id)
    if (message.error) entry.reject(new RpcError(message.error.code, message.error.message, message.error.data))
    else entry.resolve(message.result)
  }
}

/** Starts an agent's process for a LineRpc: pipes on all three streams. */
export const spawnAgent = (command: string[], cwd: string, env: Record<string, string>) =>
  Bun.spawn(commandLine(command, env.PATH), {
    cwd,
    env: { ...process.env, ...env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
