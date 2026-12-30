import { timingSafeEqual } from 'node:crypto'
import type { ServerWebSocket, Subprocess } from 'bun'
import { flvReader } from './flv.ts'
import { PAGE } from './page.ts'
import { CLIPBOARD, CONFIG, CURSOR, frameMessage, MAX_CLIPBOARD_BYTES, message, parseInput } from './protocol.ts'
import type { Controls } from './windows-input.ts'

/*
 * A machine's own screen as H.264 video, with its mouse and keyboard, on a
 * port only the sandbox can reach: core carries it to the browser like the
 * Linux desktop's (its password, its ticket, a connection of its own). Each
 * viewer gets a capture (windows-capture.ts, or ffmpeg alone), so its video
 * starts with a whole picture and goes at the pace its connection takes.
 */

const MAX_VIEWERS = 4
/** Sent and not yet drawn, past the first two frames: this much is always fine, and this much never. */
const FEW_AHEAD_BYTES = 256 * 1024
const MAX_AHEAD_BYTES = 4 * 1024 * 1024
/** Between the two, a frame may take this much longer than the quickest did (the way there and back) before the rest waits: more would only make it later. */
const LATE_MS = 120
/** The capture ends when the screen changes size (or is locked): started again, unless it keeps ending at once. */
const SETTLED_MS = 3000
const MAX_FAILURES = 4
const CURSOR_EVERY_MS = 50
/** Every this many looks at the cursor, one at the clipboard. */
const CLIPBOARD_EVERY = 8

interface Viewer {
  socket: ServerWebSocket<Viewer> | null
  capture: Subprocess | null
  /** Frames on their way, oldest first. */
  ahead: { number: number; bytes: number; at: number }[]
  /** The least time a frame has taken to be drawn, there and back. */
  quickest: number
  /** Set while it waits for the page to catch up. */
  resume: (() => void) | null
  cursor: string
}

export const serveScreen = ({
  port,
  authorization,
  captures,
  controls,
}: {
  port: number
  /** The Authorization header to let in. */
  authorization: string
  /** The programs that write the screen's video, the best first: one that gives nothing is followed by the next. */
  captures: string[][]
  controls: Controls
}) => {
  const expected = Buffer.from(authorization)
  const allowed = (req: Request) => {
    const given = Buffer.from(req.headers.get('authorization') ?? '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }
  const viewers = new Set<Viewer>()

  /** Which of `captures` gives a picture here. */
  let which = 0

  /**
   * Until the page has drawn enough of what it was sent. The capture waits
   * meanwhile, and goes on with the newest picture. How much is on its way says
   * little of whether the page is behind: far away, that's a lot of frames.
   */
  const caughtUp = async (viewer: Viewer) => {
    while (viewer.socket && viewer.ahead.length > 2) {
      const bytes = viewer.ahead.reduce((sum, frame) => sum + frame.bytes, 0)
      if (bytes <= FEW_AHEAD_BYTES) return
      if (bytes <= MAX_AHEAD_BYTES && performance.now() - viewer.ahead[0]!.at <= viewer.quickest + LATE_MS) return
      await new Promise<void>((resolve) => (viewer.resume = resolve))
    }
  }

  const stream = async (viewer: Viewer) => {
    let number = 0
    let failures = 0
    while (viewer.socket) {
      const startedAt = Date.now()
      const tried = which
      const before = number
      const child = Bun.spawn(captures[tried]!, { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit', windowsHide: true })
      viewer.capture = child
      const read = flvReader()
      for await (const chunk of child.stdout) {
        for (const piece of read(chunk)) {
          if (!viewer.socket) break
          if (piece.type === 'config') {
            viewer.socket.send(message(CONFIG, piece.data))
            continue
          }
          viewer.socket.send(frameMessage(++number, piece.key, piece.data))
          viewer.ahead.push({ number, bytes: piece.data.length, at: performance.now() })
          await caughtUp(viewer)
        }
        if (!viewer.socket) break
      }
      child.kill()
      await child.exited
      if (viewer.socket && number === before && which === tried) which = (tried + 1) % captures.length
      failures = Date.now() - startedAt < SETTLED_MS ? failures + 1 : 0
      if (failures >= MAX_FAILURES) viewer.socket?.close(1011, 'no picture')
      else if (viewer.socket) await Bun.sleep(200)
    }
  }

  let watching: ReturnType<typeof setInterval> | null = null
  const watch = () => {
    let looks = 0
    watching ??= setInterval(() => {
      const cursor = controls.cursor()
      const copied = ++looks % CLIPBOARD_EVERY === 0 ? controls.copied() : null
      const text = copied === null ? null : Buffer.from(copied)
      for (const viewer of viewers) {
        if (viewer.cursor !== cursor) viewer.socket?.send(message(CURSOR, Buffer.from((viewer.cursor = cursor))))
        if (text && text.length <= MAX_CLIPBOARD_BYTES) viewer.socket?.send(message(CLIPBOARD, text))
      }
    }, CURSOR_EVERY_MS)
  }

  return Bun.serve<Viewer>({
    hostname: '127.0.0.1',
    port,
    fetch(req, server) {
      // Pages open in the sandbox's own browser can reach this port too.
      if (!allowed(req)) return new Response('Unauthorized', { status: 401 })
      const { pathname } = new URL(req.url)
      if (pathname === '/')
        return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
      // Named as KasmVNC's, so the daemon's way straight to the browser (desktop-direct.ts) takes either.
      if (pathname !== '/websockify') return new Response('Not found', { status: 404 })
      if (viewers.size >= MAX_VIEWERS) return new Response('Busy', { status: 503 })
      if (server.upgrade(req, { data: { socket: null, capture: null, ahead: [], quickest: Infinity, resume: null, cursor: 'default' } }))
        return
      return new Response('Expected a WebSocket', { status: 426 })
    },
    websocket: {
      maxPayloadLength: MAX_CLIPBOARD_BYTES + 1024,
      open(ws) {
        ws.data.socket = ws
        viewers.add(ws.data)
        watch()
        void stream(ws.data).catch(() => ws.close(1011, 'no picture'))
      },
      message(ws, raw) {
        const input = typeof raw === 'string' ? null : parseInput(raw)
        if (!input) return
        if (input.type === 'mouse') return controls.mouse(input)
        if (input.type === 'key') return controls.key(input)
        if (input.type === 'clipboard') return controls.paste(input.text)
        const viewer = ws.data
        while (viewer.ahead.length && viewer.ahead[0]!.number <= input.frame) {
          viewer.quickest = Math.min(viewer.quickest, performance.now() - viewer.ahead.shift()!.at)
        }
        viewer.resume?.()
        viewer.resume = null
      },
      close(ws) {
        const viewer = ws.data
        viewer.socket = null
        viewer.resume?.()
        viewer.capture?.kill()
        viewers.delete(viewer)
        controls.release()
        if (viewers.size || !watching) return
        clearInterval(watching)
        watching = null
      },
    },
  })
}
