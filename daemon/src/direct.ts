import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  DAEMON_DESKTOP_PATH,
  DAEMON_ECHO_PATH,
  DAEMON_TERMINAL_PATH,
  DAEMON_TERMINAL_PORT,
  TerminalPacer,
  type TerminalPlace,
} from '@lunal/shared'
import type { ServerWebSocket } from 'bun'
import { desktopStreamClosed, desktopStreamInput, desktopStreamOpened, openDesktopStream, type DesktopStream } from './desktop-direct.ts'
import { log } from './log.ts'
import { viewTerminal, type ShellState, type View } from './terminal.ts'
import { WINDOWS } from './windows.ts'

/*
 * Shells served straight to the browser, on DAEMON_TERMINAL_PORT through the
 * provider's public URL for it: keystrokes and output skip the trip through
 * core (see DAEMON_TERMINAL_PORT in @lunal/shared for the protocol). The port
 * is open to anyone who finds the URL, so nothing is served without a ticket
 * core signed for one shell, and a ticket works once. The desktop's stream
 * goes out on the same port, under its own path (desktop-direct.ts), and so
 * does an echo, to time the way here. That one is open: it says only what it's told.
 */

const AUTH_TIMEOUT_MS = 10_000
const MAX_MESSAGE_BYTES = 128 * 1024
/** The desktop's messages run to a picture on the clipboard. */
const MAX_DESKTOP_MESSAGE_BYTES = 16 * 1024 * 1024
/** Output waiting on a slow browser, at most. The desktop's server watches its own; past this the browser starts over. */
const MAX_WAITING_BYTES = 32 * 1024 * 1024
/** Sockets yet to show a ticket, at most: past that, new ones are turned away. */
const MAX_UNAUTHED = 32
/** An echo's messages, how many it answers, and how long it's there. */
const MAX_ECHO_BYTES = 64
const MAX_ECHOES = 20
const ECHO_MS = 15_000
const MAX_ECHO_SOCKETS = 20
/** A ping this often keeps proxies from dropping an idle terminal. */
const KEEPALIVE_MS = 25_000

/** The shell a socket shows, once it has shown its ticket. */
interface Shown extends View {
  ack(bytes: number): void
  /** Sends the screen again, or what's missing from `have` on. */
  catchUp(have?: TerminalPlace): void
}

interface Message {
  type?: unknown
  ticket?: unknown
  flow?: unknown
  sync?: unknown
  have?: unknown
  data?: unknown
  n?: unknown
  bytes?: unknown
  cols?: unknown
  rows?: unknown
}

const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

const sizeOf = ({ cols, rows }: Message) => (within(cols, 10, 500) && within(rows, 5, 200) ? { cols, rows } : undefined)

const placeOf = (have: unknown): TerminalPlace | undefined => {
  if (typeof have !== 'object' || have === null) return undefined
  const { stream, at } = have as Partial<Record<keyof TerminalPlace, unknown>>
  return typeof stream === 'string' && within(at, 0, Number.MAX_SAFE_INTEGER) ? { stream, at } : undefined
}

/** What a browser that tells places apart says of itself. Undefined from an older one. */
const syncOf = ({ sync }: Message) => {
  if (typeof sync !== 'object' || sync === null) return undefined
  const { client, have } = sync as { client?: unknown; have?: unknown }
  return typeof client === 'string' && client.length > 0 && client.length <= 64 ? { client, have: placeOf(have) } : undefined
}

interface Socket {
  kind: 'terminal'
  /** Running out until it shows a ticket. */
  timer: ReturnType<typeof setTimeout> | null
  keepalive: ReturnType<typeof setInterval> | null
  shell: Shown | null
}

interface Echo {
  kind: 'echo'
  left: number
  timer: ReturnType<typeof setTimeout> | null
}

/** Tickets already used, until they expire. */
const used = new Map<string, number>()

/**
 * The shell a ticket is for, or null. A ticket is `<payload>.<signature>`:
 * the payload base64url JSON { s: token subject, t: shell id, e: expiry (ms), n: nonce },
 * signed with HMAC-SHA256 under this sandbox's daemon token (core's terminalTicket);
 * `s` is the token up to its last dot (the sandbox id and token version).
 */
const checkTicket = (ticket: string, token: string): string | null => {
  const dot = ticket.indexOf('.')
  if (dot <= 0 || ticket.length > 1024) return null
  const payload = ticket.slice(0, dot)
  const given = Buffer.from(ticket.slice(dot + 1))
  const expected = Buffer.from(createHmac('sha256', token).update(payload).digest('base64url'))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let claims: { s?: unknown; t?: unknown; e?: unknown; n?: unknown }
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  } catch {
    return null
  }
  const now = Date.now()
  for (const [nonce, expires] of used) if (expires < now) used.delete(nonce)
  if (claims.s !== token.slice(0, token.lastIndexOf('.'))) return null
  if (typeof claims.t !== 'string' || typeof claims.n !== 'string' || typeof claims.e !== 'number') return null
  if (claims.e < now || used.has(claims.n)) return null
  used.set(claims.n, claims.e)
  return claims.t
}

type AnySocket = ServerWebSocket<Socket | DesktopStream | Echo>
const isDesktop = (ws: AnySocket): ws is ServerWebSocket<DesktopStream> => ws.data.kind === 'desktop'
const isTerminal = (ws: AnySocket): ws is ServerWebSocket<Socket> => ws.data.kind === 'terminal'
const isEcho = (ws: AnySocket): ws is ServerWebSocket<Echo> => ws.data.kind === 'echo'

/** Serves shells (and the desktop) straight to browsers. The port it listens on, or null if it couldn't. */
export const serveTerminals = (token: string): number | null => {
  let unauthed = 0
  let echoes = 0
  const send = (ws: ServerWebSocket<Socket>, message: object) => ws.send(JSON.stringify(message))

  const authenticate = (ws: ServerWebSocket<Socket>, message: Message) => {
    const id = typeof message.ticket === 'string' ? checkTicket(message.ticket, token) : null
    if (!id) return ws.close(4003, 'bad ticket')
    const sync = syncOf(message)
    let closed = false
    const show = ({ data, ...state }: ShellState) => {
      if (closed) return
      if (sync) send(ws, { type: 'screen', ...state })
      else send(ws, { type: 'reset' })
      pacer?.reset()
      ws.send(data)
      pacer?.replayed(data.length)
    }
    const catchUp = (have?: TerminalPlace) => ws.data.shell?.refresh(have, show)
    const pacer = message.flow === true ? new TerminalPacer({ send: (chunk) => ws.send(chunk), resync: () => catchUp() }) : null
    viewTerminal(
      id,
      {
        output: (chunk) => {
          if (closed) return
          if (pacer) pacer.push(chunk)
          else ws.send(chunk)
        },
        close: (reason) => {
          closed = true
          ws.close(reason === 'ended' ? 1000 : 4001, reason)
        },
      },
      sync ? { ...sync, size: sizeOf(message) } : { placeOnly: true },
      (view) => {
        if (!view) return ws.close(4004, 'no such terminal')
        // Gone while it was asked for.
        if (ws.readyState !== WebSocket.OPEN) return view.detach()
        ws.data.shell = { ...view, ack: (bytes) => pacer?.ack(bytes), catchUp }
        ws.data.keepalive = setInterval(() => ws.ping(), KEEPALIVE_MS)
        if (sync) show(view.state)
        else send(ws, { type: 'ready' })
      },
    )
  }

  try {
    Bun.serve<Socket | DesktopStream | Echo>({
      port: DAEMON_TERMINAL_PORT,
      hostname: '0.0.0.0',
      // A daemon taking over from an older one starts while it still listens. (Windows can't, and stops the old one first.)
      reusePort: !WINDOWS,
      fetch(req, server) {
        const { pathname } = new URL(req.url)
        if (pathname === DAEMON_ECHO_PATH) {
          if (echoes >= MAX_ECHO_SOCKETS) return new Response('Busy', { status: 503 })
          if (server.upgrade(req, { data: { kind: 'echo', left: MAX_ECHOES, timer: null } })) return
          return new Response('Expected a WebSocket', { status: 426 })
        }
        if (pathname.startsWith(`${DAEMON_DESKTOP_PATH}/`))
          return openDesktopStream(req, pathname, (options) => server.upgrade(req, options))
        if (pathname !== DAEMON_TERMINAL_PATH) return new Response('Not found', { status: 404 })
        if (unauthed >= MAX_UNAUTHED) return new Response('Busy', { status: 503 })
        if (server.upgrade(req, { data: { kind: 'terminal', timer: null, keepalive: null, shell: null } })) return
        return new Response('Expected a WebSocket', { status: 426 })
      },
      websocket: {
        maxPayloadLength: MAX_DESKTOP_MESSAGE_BYTES,
        backpressureLimit: MAX_WAITING_BYTES,
        open(ws) {
          if (isDesktop(ws)) return desktopStreamOpened(ws)
          if (isEcho(ws)) {
            echoes++
            ws.data.timer = setTimeout(() => ws.close(1000), ECHO_MS)
            return
          }
          if (!isTerminal(ws)) return
          unauthed++
          ws.data.timer = setTimeout(() => ws.close(4003, 'no ticket'), AUTH_TIMEOUT_MS)
        },
        message(ws, raw) {
          if (isDesktop(ws)) return desktopStreamInput(ws, raw)
          if (isEcho(ws)) {
            if (ws.data.left-- > 0 && raw.length <= MAX_ECHO_BYTES) ws.send(raw)
            else ws.close(1008)
            return
          }
          if (!isTerminal(ws)) return
          if (typeof raw !== 'string') return
          if (raw.length > MAX_MESSAGE_BYTES) return ws.close(1009, 'too big')
          let message: Message
          try {
            message = JSON.parse(raw)
          } catch {
            return
          }
          const shell = ws.data.shell
          if (!shell) {
            if (message.type !== 'auth' || !ws.data.timer) return
            clearTimeout(ws.data.timer)
            ws.data.timer = null
            unauthed--
            return authenticate(ws, message)
          }
          if (message.type === 'input' && typeof message.data === 'string')
            shell.input(message.data, within(message.n, 1, Number.MAX_SAFE_INTEGER) ? message.n : undefined)
          else if (message.type === 'ack' && typeof message.bytes === 'number' && message.bytes >= 0) shell.ack(message.bytes)
          else if (message.type === 'ping') send(ws, { type: 'pong' })
          else if (message.type === 'sync') shell.catchUp(placeOf(message.have))
          else if (message.type === 'resize') {
            const size = sizeOf(message)
            if (size) shell.resize(size.cols, size.rows)
          }
        },
        close(ws) {
          if (isDesktop(ws)) return desktopStreamClosed(ws)
          if (isEcho(ws)) {
            echoes--
            clearTimeout(ws.data.timer!)
            return
          }
          if (!isTerminal(ws)) return
          if (ws.data.timer) {
            clearTimeout(ws.data.timer)
            unauthed--
          }
          if (ws.data.keepalive) clearInterval(ws.data.keepalive)
          ws.data.shell?.detach()
        },
      },
    })
  } catch (error) {
    log.warn('terminals not served straight', { error: error instanceof Error ? error.message : String(error) })
    return null
  }
  return DAEMON_TERMINAL_PORT
}
