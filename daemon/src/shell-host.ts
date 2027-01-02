import { chmodSync, closeSync, existsSync, linkSync, mkdirSync, openSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TerminalInfo } from '@lunal/shared'
import { SHELLS_ARG, VERSION } from './config.ts'
import { log } from './log.ts'
import { MethodError } from './rpc.ts'
import { Shells, type OpenShell, type ShellEvents, type SyncShell } from './shells.ts'
import { WINDOWS } from './windows.ts'

/*
 * The shells live in a process of their own (as VS Code's do, in its "pty
 * host"), so what runs in them goes on when the daemon is replaced by a newer
 * one, or crashes. It's this same program, started as `lunal-shells <socket>`:
 * the daemon connects to its socket, or starts one if nothing answers there.
 * It knows nothing but the shells, so it has no reason to change or to fail.
 *
 * Its own process name matters: core stops the daemon by name.
 *
 * Both ways, messages are a length, a JSON head and bytes. Everything about a
 * shell goes in order on the one connection, so an answer to `sync` keeps its
 * place among the output.
 */

const PROCESS_NAME = 'lunal-shells'
/** What the two understand of each other: a host that speaks another is replaced, its shells with it. */
const PROTOCOL = 1
/** With no shell open for this long, it ends. */
const IDLE_MS = 10 * 60_000
/** With no daemon for this long, so do its shells. */
const ORPHAN_MS = 8 * 60 * 60_000
const START_MAX_MS = 5_000
const MAX_FRAME_BYTES = 64 * 1024 * 1024

/** What the daemon does with shells, in this process or another. */
export interface ShellHost {
  open(params: OpenShell): Promise<{ pid: number | null; skipped?: boolean }>
  close(id: string): void
  closeAll(): void
  input(id: string, data: string, from?: { client: string; n: number }): void
  resize(id: string, cols: number, rows: number): void
  sync(id: string, tag: string, params: SyncShell): void
  list(history?: boolean): Promise<TerminalInfo[]>
  text(id: string, lines: number): Promise<string | null>
  typeAndWait(id: string, data: string): Promise<boolean>
}

const CALLS = ['open', 'list', 'text', 'typeAndWait'] as const
const TELLS = ['close', 'closeAll', 'input', 'resize', 'sync'] as const
type Call = (typeof CALLS)[number]
type Tell = (typeof TELLS)[number]

type Head =
  // to the host
  | { type: 'call'; n: number; method: Call; args: unknown[] }
  | { type: 'tell'; method: Tell; args: unknown[] }
  | { type: 'quit' }
  // to the daemon
  | { type: 'hello'; protocol: number; version: string; shells: string[] }
  | { type: 'answer'; n: number; result?: unknown; error?: { code: string; message: string } }
  | { type: 'output'; id: string; at: number }
  | { type: 'screen'; id: string; tag: string; state: object | null }
  | { type: 'exit'; id: string; code: number | null }
  | { type: 'busy' }

const NOTHING = new Uint8Array()

export const encodeFrame = (head: Head, body: Uint8Array = NOTHING) => {
  const json = Buffer.from(JSON.stringify(head))
  const frame = Buffer.allocUnsafe(8 + json.length + body.length)
  frame.writeUInt32BE(json.length + body.length, 0)
  frame.writeUInt32BE(json.length, 4)
  json.copy(frame, 8)
  frame.set(body, 8 + json.length)
  return frame
}

/** Puts messages back together from however the socket cuts them. Throws on what can't be one. */
export const frameReader = (onFrame: (head: Head, body: Uint8Array) => void) => {
  let chunks: Buffer[] = []
  let length = 0
  return (chunk: Buffer) => {
    chunks.push(chunk)
    length += chunk.length
    while (length >= 8) {
      if (chunks.length > 1 && chunks[0]!.length < 8) chunks = [Buffer.concat(chunks)]
      const size = chunks[0]!.readUInt32BE(0)
      if (size > MAX_FRAME_BYTES) throw new Error('Not a message')
      if (length < 8 + size) return
      const all = chunks.length > 1 ? Buffer.concat(chunks) : chunks[0]!
      const body = 8 + all.readUInt32BE(4)
      const end = 8 + size
      const rest = all.subarray(end)
      chunks = rest.length ? [rest] : []
      length = rest.length
      // Copied: it's kept, and the rest of what it came in isn't.
      onFrame(JSON.parse(all.toString('utf8', 8, body)) as Head, new Uint8Array(all.subarray(body, end)))
    }
  }
}

const errorOf = (error: unknown) => ({
  code: error instanceof MethodError ? error.code : 'failed',
  message: error instanceof Error ? error.message : String(error),
})

// ---- The host ----

/** Serves `shells` on a socket. Returns what stops it. */
export const serveShells = (path: string, makeShells: (events: ShellEvents) => ShellHost, onIdle: () => void) => {
  const daemons = new Map<number, Socket>()
  const open = new Set<string>()
  let count = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const tellAll = (frame: Uint8Array) => {
    for (const socket of daemons.values()) socket.write(frame)
  }
  /** Ends it once it has nothing to do, or nobody to do it for. */
  const rest = () => {
    clearTimeout(timer)
    if (!open.size) timer = setTimeout(onIdle, IDLE_MS)
    else if (!daemons.size) timer = setTimeout(onIdle, ORPHAN_MS)
  }
  const shells = makeShells({
    output: (id, data, at) => tellAll(encodeFrame({ type: 'output', id, at }, data)),
    // A tag says whose question it was: two daemons overlap for a moment as one replaces the other.
    screen: (id, tag, state) => {
      const colon = tag.indexOf(':')
      const { data = NOTHING, ...rest } = state ?? {}
      daemons
        .get(Number(tag.slice(0, colon)))
        ?.write(encodeFrame({ type: 'screen', id, tag: tag.slice(colon + 1), state: state && rest }, data))
    },
    exit: (id, code) => {
      open.delete(id)
      tellAll(encodeFrame({ type: 'exit', id, code }))
      rest()
    },
    busy: () => tellAll(encodeFrame({ type: 'busy' })),
  })

  const server = createServer((socket) => {
    const me = ++count
    daemons.set(me, socket)
    rest()
    socket.write(encodeFrame({ type: 'hello', protocol: PROTOCOL, version: VERSION, shells: [...open] }))
    const read = frameReader((head, body) => {
      if (head.type === 'quit') return onIdle()
      if (head.type === 'tell') {
        const args = head.args as [string, string, ...unknown[]]
        if (head.method === 'sync') args[1] = `${me}:${args[1]}`
        ;(shells[head.method] as (...args: unknown[]) => void)(...args)
        if (head.method === 'close') open.delete(args[0])
        if (head.method === 'closeAll') open.clear()
        return rest()
      }
      if (head.type !== 'call') return
      const { n, method, args } = head
      if (method === 'open' && body.length) (args[0] as OpenShell).history = body
      const id = method === 'open' ? (args[0] as OpenShell).id : null
      const isNew = id !== null && !open.has(id)
      // Before it's asked: it may end before it has answered.
      if (isNew) open.add(id)
      const answer = (shells[method] as (...args: unknown[]) => Promise<unknown>)(...args)
      answer.then(
        (result) => {
          if (isNew && (result as { skipped?: boolean }).skipped) open.delete(id)
          socket.write(encodeFrame({ type: 'answer', n, result }))
        },
        (error: unknown) => {
          const said = errorOf(error)
          if (isNew && said.code !== 'exists') open.delete(id)
          socket.write(encodeFrame({ type: 'answer', n, error: said }))
        },
      )
    })
    socket.on('data', (chunk) => {
      try {
        read(chunk)
      } catch {
        socket.destroy()
      }
    })
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      daemons.delete(me)
      rest()
    })
  })
  server.listen(path, () => chmodSync(path, 0o600))
  rest()
  return () => {
    clearTimeout(timer)
    shells.closeAll()
    for (const socket of daemons.values()) socket.destroy()
    server.close()
  }
}

/** This program, started as the shells' own process. */
export const runShells = (path: string) => {
  // Its name, for whoever stops the daemon by its own (Linux; elsewhere it's the file it was started from).
  try {
    writeFileSync('/proc/self/comm', PROCESS_NAME)
  } catch {
    // No /proc.
  }
  const stop = serveShells(
    path,
    (events) => new Shells(events),
    () => {
      stop()
      process.exit(0)
    },
  )
  // The daemon's own end is none of its business.
  process.on('SIGHUP', () => {})
  process.on('uncaughtException', (error) => log.error('shells', { error: error.stack ?? String(error) }))
}

// ---- The daemon's side ----

interface Link {
  send(head: Head, body?: Uint8Array): void
}

/** Shells in the other process. It's started by the first thing that needs it. */
export class HostedShells implements ShellHost {
  private link: Link | null = null
  private linking: Promise<Link> | null = null
  private starting = false
  private readonly waiting = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>()
  private readonly asked = new Map<string, string>()
  private readonly shells = new Set<string>()
  /** Every id opened by this daemon: the process may end and start again meanwhile. */
  private readonly opened = new Set<string>()
  private n = 0

  constructor(
    private readonly path: string,
    private readonly events: ShellEvents,
    /** Starts the process, which will listen on `path`. */
    private readonly start: () => void,
  ) {}

  /** Picks up the shells of a process that's there already, without starting one. Their ids. */
  async adopt(): Promise<string[]> {
    if (!existsSync(this.path)) return []
    await this.reach(false).catch(() => {})
    return [...this.shells]
  }

  async open({ history, ...params }: OpenShell) {
    if (params.once && this.opened.has(params.id)) return { pid: null, skipped: true }
    this.opened.add(params.id)
    const isNew = !this.shells.has(params.id)
    // Before it's asked: it may end before it has answered.
    this.shells.add(params.id)
    // This daemon's variables, not those of the one that started the process.
    const env = { ...(process.env as Record<string, string>), ...params.env }
    try {
      const opened = (await this.call('open', [{ ...params, env }], history)) as { pid: number | null; skipped?: boolean }
      if (isNew && opened.skipped) this.shells.delete(params.id)
      return opened
    } catch (error) {
      if (isNew && !(error instanceof MethodError && error.code === 'exists')) this.shells.delete(params.id)
      throw error
    }
  }

  close(id: string) {
    this.shells.delete(id)
    this.tell('close', id)
  }

  closeAll() {
    this.shells.clear()
    this.tell('closeAll')
  }

  input(id: string, data: string, from?: { client: string; n: number }) {
    this.tell('input', id, data, from)
  }

  resize(id: string, cols: number, rows: number) {
    this.tell('resize', id, cols, rows)
  }

  sync(id: string, tag: string, params: SyncShell) {
    if (this.nothing) return this.events.screen(id, tag, null)
    this.asked.set(tag, id)
    this.tell('sync', id, tag, params)
  }

  list(history = false) {
    if (this.nothing) return Promise.resolve([])
    return this.call('list', [history]) as Promise<TerminalInfo[]>
  }

  text(id: string, lines: number) {
    if (this.nothing) return Promise.resolve(null)
    return this.call('text', [id, lines]) as Promise<string | null>
  }

  typeAndWait(id: string, data: string) {
    if (this.nothing) return Promise.resolve(false)
    return this.call('typeAndWait', [id, data]) as Promise<boolean>
  }

  /** No process, so no shells: asking isn't worth starting one. */
  private get nothing() {
    return !this.link && !this.linking && !existsSync(this.path)
  }

  private async call(method: Call, args: unknown[], body?: Uint8Array) {
    const link = this.link ?? (await this.reach())
    const n = ++this.n
    return new Promise((resolve, reject) => {
      this.waiting.set(n, { resolve, reject })
      link.send({ type: 'call', n, method, args }, body)
    })
  }

  private tell(method: Tell, ...args: unknown[]) {
    if (this.nothing) return
    if (this.link) return this.link.send({ type: 'tell', method, args })
    // In order: what waits for the connection goes out as it waited.
    this.reach().then(
      (link) => link.send({ type: 'tell', method, args }),
      () => this.lost(),
    )
  }

  /** The connection, made if need be, to a process started if need be. */
  private reach(start = true): Promise<Link> {
    // One that only looks for a process doesn't start it: whoever needs it does, after.
    if (this.linking) return start && !this.starting ? this.linking.catch(() => this.reach()) : this.linking
    this.starting = start
    this.linking = this.make(start).finally(() => (this.linking = null))
    return this.linking
  }

  private async make(start: boolean): Promise<Link> {
    const there = await this.dial().catch(() => null)
    if (there) return there
    // Left behind by one that's gone.
    rmSync(this.path, { force: true })
    if (!start) throw new Error('No shells')
    try {
      this.start()
      const until = Date.now() + START_MAX_MS
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 15))
        const link = await this.dial().catch(() => null)
        if (link) return link
      }
      log.warn('the terminals’ process didn’t start')
    } catch (error) {
      log.warn('the terminals’ process can’t start', { error: String(error) })
    }
    return (this.link = this.inside())
  }

  /** Shells in this process after all, where another can't be started: they end with the daemon. */
  private inside(): Link {
    const shells = new Shells(this.events)
    return {
      send: (head, body) => {
        if (head.type === 'tell') return (shells[head.method] as (...args: unknown[]) => void)(...head.args)
        if (head.type !== 'call') return
        const { n, method, args } = head
        if (method === 'open' && body) (args[0] as OpenShell).history = body
        ;(shells[method] as (...args: unknown[]) => Promise<unknown>)(...args).then(
          (result) => this.hear({ type: 'answer', n, result }, NOTHING),
          (error: unknown) => this.hear({ type: 'answer', n, error: errorOf(error) }, NOTHING),
        )
      },
    }
  }

  private dial() {
    return new Promise<Link>((resolve, reject) => {
      const socket = connect(this.path)
      const link: Link = { send: (head, body) => void socket.write(encodeFrame(head, body)) }
      const read = frameReader((head, body) => {
        if (head.type !== 'hello') return this.hear(head, body)
        const old = head.protocol !== PROTOCOL || (head.version !== VERSION && !head.shells.length)
        if (old) {
          // From before an update, with nothing running in it (or nothing to say to it): a new one takes its place.
          // Once it's gone: ending, it removes its socket.
          link.send({ type: 'quit' })
          return void setTimeout(() => socket.destroy(), 1_000)
        }
        for (const id of head.shells) this.shells.add(id)
        this.link = link
        resolve(link)
      })
      socket.on('data', (chunk) => {
        try {
          read(chunk)
        } catch {
          socket.destroy()
        }
      })
      socket.on('error', reject)
      socket.on('close', () => {
        reject(new Error('Closed'))
        if (this.link !== link) return
        this.link = null
        this.lost()
      })
    })
  }

  private hear(head: Head, body: Uint8Array) {
    switch (head.type) {
      case 'output':
        return this.events.output(head.id, body, head.at)
      case 'screen':
        this.asked.delete(head.tag)
        return this.events.screen(
          head.id,
          head.tag,
          head.state && ({ ...head.state, data: body } as NonNullable<Parameters<ShellEvents['screen']>[2]>),
        )
      case 'exit':
        this.shells.delete(head.id)
        return this.events.exit(head.id, head.code)
      case 'busy':
        return this.events.busy()
      case 'answer': {
        const asker = this.waiting.get(head.n)
        this.waiting.delete(head.n)
        if (head.error) asker?.reject(new MethodError(head.error.code, head.error.message))
        else asker?.resolve(head.result)
      }
    }
  }

  /** The process is gone, and the shells with it. */
  private lost() {
    for (const { reject } of this.waiting.values()) reject(new MethodError('failed', 'The terminals’ process ended.'))
    this.waiting.clear()
    for (const [tag, id] of this.asked) this.events.screen(id, tag, null)
    this.asked.clear()
    const gone = [...this.shells]
    this.shells.clear()
    for (const id of gone) this.events.exit(id, null)
  }
}

/** Where the process listens: a folder only this user can open. */
const socketPath = () => {
  for (const base of [join(homedir(), '.lunal', 'run'), join(tmpdir(), `lunal-run-${process.getuid?.() ?? 0}`)]) {
    try {
      mkdirSync(base, { recursive: true, mode: 0o700 })
      chmodSync(base, 0o700)
      const path = join(base, 'shells.sock')
      // A socket's path can't be longer than about this.
      if (path.length < 100) return path
    } catch {
      // Can't write there.
    }
  }
  return null
}

/** The file it's started from: this program under the process's own name, where that's possible. */
const program = (folder: string) => {
  const named = join(folder, PROCESS_NAME)
  try {
    if (existsSync(named)) unlinkSync(named)
  } catch {
    // Not there.
  }
  // macOS names a process after the file a link leads to, so there it has to be a second name for the file itself.
  for (const link of process.platform === 'darwin' ? [linkSync] : [symlinkSync, linkSync]) {
    try {
      link(process.execPath, named)
      return named
    } catch {
      // Another disk.
    }
  }
  return process.execPath
}

const startShells = (path: string) => {
  const compiled = /\$bunfs|~BUN/.test(import.meta.url)
  const command = compiled ? [program(join(path, '..')), SHELLS_ARG, path] : [process.execPath, Bun.main, SHELLS_ARG, path]
  const output = openSync(join(path, '..', 'shells.log'), 'w', 0o600)
  Bun.spawn(command, {
    cwd: '/',
    // As it is now: without the sandbox's token, which the daemon took out.
    env: process.env,
    // Out of the daemon's session, so ending that doesn't end this.
    detached: true,
    stdio: ['ignore', output, output],
  }).unref()
  closeSync(output)
}

/** The shells: in a process of their own, except on Windows, which can't replace a program that's running. */
export const makeShells = (events: ShellEvents): ShellHost & { adopt?(): Promise<string[]> } => {
  const path = WINDOWS ? null : socketPath()
  if (!path) return new Shells(events)
  return new HostedShells(path, events, () => startShells(path))
}
