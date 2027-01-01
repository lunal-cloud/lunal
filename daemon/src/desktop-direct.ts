import { randomBytes } from 'node:crypto'
import { DAEMON_DESKTOP_PATH, DESKTOP_ACTIVE_EVERY_MS, isDesktopInput } from '@lunal/shared'
import type { ServerWebSocket } from 'bun'
import { headStart } from './head-start.ts'
import { holdBack } from './hold-back.ts'
import * as p from './params.ts'
import type { Rpc } from './rpc.ts'

/*
 * The desktop's stream straight to the browser, on the port shells are served
 * on (direct.ts; see DAEMON_DESKTOP_PATH in @lunal/shared). That port is open
 * to anyone who finds the URL, so a stream needs a token core asked for
 * (`desktop.link`): it's in the path, as the desktop's viewer can't send
 * anything else first. The desktop's password is added here, and never
 * reaches the browser.
 */

const MAX_LINKS = 100
const MAX_STREAMS = 20
const OPEN_TIMEOUT_MS = 10_000

const links = new Map<string, { port: number; authorization: string; until: number }>()
let streams = 0
/** The way to core, which doesn't see these streams: told when one is used, so the sandbox doesn't pause under it. */
let core: Rpc | null = null
let activeAt = 0

export const registerDesktopLinks = (rpc: Rpc) => {
  core = rpc
  rpc.on('desktop.link', async (raw) => {
    const params = p.object(raw)
    const link = {
      port: p.int(params, 'port', 1, 65535),
      authorization: p.string(params, 'authorization', 1024),
      until: Date.now() + p.int(params, 'ttlMs', 1000, 24 * 60 * 60_000),
    }
    for (const [token, { until }] of links) if (until < Date.now()) links.delete(token)
    // The oldest goes: a Map keeps the order they were added in.
    if (links.size >= MAX_LINKS) links.delete(links.keys().next().value!)
    const token = randomBytes(32).toString('base64url')
    links.set(token, link)
    return { path: `${DAEMON_DESKTOP_PATH}/${token}` }
  })
}

/** One browser's stream, and the desktop's side of it. */
export interface DesktopStream {
  kind: 'desktop'
  upstream: WebSocket
  /** What the desktop said before the browser's side was open. */
  early: (string | ArrayBuffer)[]
  browser: ServerWebSocket<DesktopStream> | null
  /** To be called after each message to the browser (hold-back.ts). */
  sent(): void
  /** Whether a message from the browser goes on to the desktop (head-start.ts). */
  passes(data: string | Buffer): boolean
}

const relay = (stream: DesktopStream, data: string | ArrayBuffer) => {
  if (!stream.browser) return void stream.early.push(data)
  // 0: dropped, with the browser too far behind. A stream with a hole in it is no use: it connects again.
  if (stream.browser.send(data) === 0) return stream.browser.close(1013, 'too slow')
  stream.sent()
}

/** Answers a request under DAEMON_DESKTOP_PATH: the desktop's stream, for one with a good token. */
export const openDesktopStream = async (
  req: Request,
  pathname: string,
  upgrade: (options: { data: DesktopStream; headers?: Record<string, string> }) => boolean,
) => {
  const link = links.get(pathname.slice(DAEMON_DESKTOP_PATH.length + 1))
  if (!link || link.until < Date.now()) return new Response('Not found', { status: 404 })
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 })
  if (streams >= MAX_STREAMS) return new Response('Busy', { status: 503 })

  streams++
  const protocols = (req.headers.get('sec-websocket-protocol') ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  // Bun's WebSocket takes headers. KasmVNC turns away a WebSocket with no Origin, whatever it says.
  const upstream = new WebSocket(`ws://127.0.0.1:${link.port}/websockify`, {
    headers: { authorization: link.authorization, origin: `http://127.0.0.1:${link.port}` },
    protocols,
  } as unknown as string[])
  upstream.binaryType = 'arraybuffer'
  const start = headStart((data) => upstream.send(data))
  const stream: DesktopStream = {
    kind: 'desktop',
    upstream,
    early: [],
    browser: null,
    sent: holdBack(upstream, () => stream.browser?.getBufferedAmount() ?? 0),
    passes: start.passes,
  }
  upstream.onmessage = (event) => {
    start.heard(event.data as string | ArrayBuffer)
    relay(stream, event.data as string | ArrayBuffer)
  }
  const opened = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), OPEN_TIMEOUT_MS)
    const done = (open: boolean) => {
      clearTimeout(timer)
      resolve(open)
    }
    upstream.onopen = () => done(true)
    upstream.onerror = () => done(false)
    // For as long as it lives: the desktop stopped, or the browser left (which closes this).
    upstream.onclose = () => {
      done(false)
      streams--
      stream.browser?.close(1001, 'desktop closed')
    }
  })
  const upgraded =
    opened && upgrade({ data: stream, ...(upstream.protocol && { headers: { 'sec-websocket-protocol': upstream.protocol } }) })
  if (upgraded) return
  upstream.close()
  return new Response('The desktop isn’t running', { status: 502 })
}

/** The browser's side is open: it gets what the desktop has said so far, and all it says from here on. */
export const desktopStreamOpened = (ws: ServerWebSocket<DesktopStream>) => {
  const { upstream, early } = ws.data
  ws.data.browser = ws
  for (const data of early.splice(0)) relay(ws.data, data)
  if (upstream.readyState !== WebSocket.OPEN) ws.close(1001, 'desktop closed')
}

export const desktopStreamInput = (ws: ServerWebSocket<DesktopStream>, data: string | Buffer) => {
  if (!ws.data.passes(data)) return
  if (ws.data.upstream.readyState === WebSocket.OPEN) ws.data.upstream.send(data as string)
  if (typeof data === 'string' || !isDesktopInput(data) || Date.now() - activeAt < DESKTOP_ACTIVE_EVERY_MS) return
  activeAt = Date.now()
  core?.emit('desktop.active', {})
}

export const desktopStreamClosed = (ws: ServerWebSocket<DesktopStream>) => {
  ws.data.browser = null
  ws.data.upstream.close()
}
