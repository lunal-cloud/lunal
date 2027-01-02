import { randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  DAEMON_ECHO_PATH,
  DAEMON_TERMINAL_PORT,
  DESKTOP_ACTIVE_EVERY_MS,
  isDesktopInput,
  previewClose,
  type HeaderList,
  type HttpResponseHead,
} from '@lunal/shared'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { devtoolsToken, previewSignature } from '../lib/crypto.js'
import { localLocation, previewBase as base } from '../lib/preview-url.js'
import { prisma } from '../lib/prisma.js'
import { readResponseHead, wireText } from '../lib/response-head.js'
import { MAX_QUEUED_BYTES, openQueue } from '../lib/sandbox-queue.js'
import { callDaemon, daemonStatus, followDaemon, notifyDaemon, offerLink, onDaemonEvent, sendDaemonWsMessage } from './daemon-gateway.js'
import { ensureDaemon } from './daemon-service.js'
import { authorizeDesktopRequest, desktopAuthorization, DESKTOP_PORT, ECHO_PATH } from './desktop-access.js'
import {
  isSharedViewerFile,
  keepViewerFile,
  keptViewerFile,
  MAX_VIEWER_FILE_BYTES,
  pathInSandbox,
  viewerFileName,
  viewerResponse,
  type ViewerFile,
} from './desktop-viewer.js'
import { CHII_TARGET_JS, type createDevtoolsServer } from './devtools-service.js'
import { sandboxToucher, withSandboxAwake } from './sandbox-service.js'

/*
 * Serves task previews on their own origin, <sandbox>-<port>-<signature>.<preview domain>,
 * and carries them to localhost:<port> in the sandbox through its daemon:
 * the same way on every provider, with nothing in the sandbox exposed.
 *
 * The hostname is the credential: it's signed with the server key, and only
 * handed to the sandbox's owner. Its own origin keeps the previewed app away
 * from Lunal's cookies and storage.
 *
 * Each page gets two scripts, served from the preview's own origin (so a CSP
 * allowing 'self' allows them): one telling the browser view the page's
 * title, favicon and address, and Chii's DevTools agent.
 *
 * The desktop's port (KasmVNC) is the exception: it only answers under a
 * ticket from our API (/_desktop/<ticket>/…, see desktop-access), gets its
 * password added here, and its pages are passed on untouched. The files of its
 * viewer come from here once a sandbox has served them (desktop-viewer).
 */

const SUFFIX = `.${base.hostname}`
const LABEL = /^([a-z0-9]{8,40})-(\d{1,5})-([0-9a-f]{24})$/
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host']
const MAX_REQUEST_BYTES = 10 * 1024 * 1024
/** Larger pages are passed through without our scripts. */
const MAX_INJECT_BYTES = 5 * 1024 * 1024
const RESPONSE_HEAD_TIMEOUT_MS = 120_000
/** Of a body that arrives before its head is dealt with. It's a moment: more isn't a daemon's doing. */
const MAX_EARLY_BYTES = 1024 * 1024
/** Sandbox owner and keep-awake, looked up once a minute per sandbox. */
const CACHE_MS = 60_000

type Preview = { label: string; sandboxId: string; port: number }

/** The preview label in a Host header, if it is one of ours with a valid signature. */
const previewLabel = (hostHeader: string | undefined): Preview | null => {
  const host = (hostHeader ?? '').toLowerCase().replace(/:\d+$/, '')
  if (!host.endsWith(SUFFIX)) return null
  const label = host.slice(0, -SUFFIX.length)
  const match = LABEL.exec(label)
  if (!match) return null
  const [, sandboxId, portText, signature] = match as unknown as [string, string, string, string]
  const port = Number(portText)
  const expected = Buffer.from(previewSignature(sandboxId, port))
  if (port < 1 || port > 65535 || signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), expected)) return null
  return { label, sandboxId, port }
}

// ── The sandbox's daemon ──

const sandboxes = new Map<string, { touch: () => void; expires: number }>()

/** Has the next request for the sandbox's previews or desktop look it and its owner up again. */
export const forgetPreviews = (sandboxId: string) => void sandboxes.delete(sandboxId)

/** Makes sure the sandbox is awake with its daemon connected; counts as use. False if it's gone, or its owner is blocked. */
const reach = async (sandboxId: string) => {
  const cached = sandboxes.get(sandboxId)
  if (cached && cached.expires > Date.now() && daemonStatus(sandboxId).connected) {
    cached.touch()
    return true
  }
  // A link to a preview or the desktop carries no sign-in, so a block is checked here.
  const sandbox = await prisma.sandbox.findUnique({
    where: { id: sandboxId, user: { blocked: false } },
    select: { userId: true, status: true },
  })
  if (!sandbox || sandbox.status === 'TERMINATED' || sandbox.status === 'ERROR') return false
  await withSandboxAwake(sandbox.userId, sandboxId, 60_000, () => ensureDaemon(sandbox.userId, sandboxId))
  const touch = await sandboxToucher(sandbox.userId, sandboxId)
  sandboxes.set(sandboxId, { touch, expires: Date.now() + CACHE_MS })
  return true
}

/**
 * What keeps a sandbox up without coming through here: using its desktop on a
 * stream straight from the daemon, and a command at work in one of its
 * terminals (a long build, with nobody typing).
 */
export const serveSandboxActivity = () => {
  for (const event of ['desktop.active', 'terminal.busy'] as const)
    onDaemonEvent(event, (sandboxId) => void reach(sandboxId).catch(() => {}))
}

/*
 * The daemon's events for preview traffic, routed by stream id: one listener
 * per sandbox rather than one per request.
 */
type StreamHandler = (event: string, data: Record<string, unknown> | null) => void
const routes = new Map<string, { handlers: Map<string, StreamHandler>; stop: () => void }>()

const subscribe = (sandboxId: string, id: string, handler: StreamHandler) => {
  let route = routes.get(sandboxId)
  if (!route) {
    const handlers = new Map<string, StreamHandler>()
    const stop = followDaemon(sandboxId, {
      onEvent: (event, data) => {
        if (!event.startsWith('http.') && !event.startsWith('ws.')) return
        const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null
        const target = typeof fields?.id === 'string' ? handlers.get(fields.id) : undefined
        target?.(event, fields)
      },
      onDisconnect: () => {
        if (routes.get(sandboxId)?.handlers === handlers) routes.delete(sandboxId)
        for (const handle of [...handlers.values()]) handle('disconnect', null)
        handlers.clear()
      },
    })
    route = { handlers, stop }
    routes.set(sandboxId, route)
  }
  const handlers = route.handlers
  handlers.set(id, handler)
  return () => {
    handlers.delete(id)
    const current = routes.get(sandboxId)
    if (current?.handlers === handlers && !handlers.size) {
      current.stop()
      routes.delete(sandboxId)
    }
  }
}

/** The browser's headers, as the server in the sandbox should see them: it's being asked for localhost. */
const localHeaders = (incoming: IncomingMessage['headers'], port: number): HeaderList => {
  const list: HeaderList = []
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.includes(name)) continue
    // Same-origin checks (CSRF, server actions) compare this with the host.
    if (name === 'origin') {
      list.push([name, `http://localhost:${port}`])
      continue
    }
    for (const item of Array.isArray(value) ? value : [value]) list.push([name, item])
  }
  list.push(['host', `localhost:${port}`])
  return list
}

const readBody = (req: IncomingMessage) =>
  new Promise<Buffer | null>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_REQUEST_BYTES) {
        req.destroy()
        return resolve(null)
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

/** Raw bytes from a binary daemon frame, or base64 from an older daemon. */
const payloadBytes = (value: unknown): Buffer | null => {
  if (value instanceof Uint8Array) return Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return typeof value === 'string' ? Buffer.from(value, 'base64') : null
}

/**
 * An HTTP request to localhost:<port> in the sandbox. Calls back with the
 * response's head, then its body in pieces, then the end (with an error, if
 * it failed: "refused" when nothing listens there); `cancel` stops it, and
 * `hold` has the sandbox wait before it sends more.
 */
const requestLocal = (
  preview: Preview,
  request: { method: string; path: string; headers: HeaderList; body?: Buffer },
  on: { head(head: HttpResponseHead): void; data(chunk: Buffer): void; end(error?: string): void },
) => {
  const id = randomUUID()
  let started = false
  let finished = false
  // Pieces can arrive before the head's promise settles: held until then.
  const early: [string, Record<string, unknown> | null][] = []
  let earlyBytes = 0
  const finish = (error?: string) => {
    if (finished) return
    finished = true
    early.length = 0
    unsubscribe()
    on.end(error)
  }
  const stop = (why: string) => {
    if (finished) return
    notifyDaemon(preview.sandboxId, 'http.cancel', { id })
    finish(why)
  }
  const handle: StreamHandler = (event, data) => {
    if (finished) return
    const bytes = event === 'http.data' ? payloadBytes(data?.data) : null
    if (!started) {
      earlyBytes += bytes?.length ?? 0
      if (earlyBytes > MAX_EARLY_BYTES) return stop('The response came without a head.')
      return void early.push([event, data])
    }
    if (event === 'http.data') {
      if (bytes) on.data(bytes)
    } else if (event === 'http.end') finish(typeof data?.error === 'string' ? data.error : undefined)
    else if (event === 'disconnect') finish('The sandbox disconnected.')
  }
  const unsubscribe = subscribe(preview.sandboxId, id, handle)

  callDaemon(
    preview.sandboxId,
    'http.request',
    {
      id,
      port: preview.port,
      method: request.method,
      path: request.path,
      headers: request.headers,
      body: request.body?.length ? request.body.toString('base64') : undefined,
    },
    { timeoutMs: RESPONSE_HEAD_TIMEOUT_MS },
  )
    .then(
      (answer) => {
        if (finished) return
        const head = readResponseHead(answer)
        if (!head) return stop('That isn’t an HTTP response.')
        on.head(head)
        started = true
        for (const [event, data] of early.splice(0)) handle(event, data)
      },
      (error: unknown) => {
        const code = (error as { code?: string }).code ?? ''
        finish(`${code} ${error instanceof Error ? error.message : String(error)}`)
      },
    )
    .catch((error: unknown) => {
      console.error('[preview] response not passed on', preview.sandboxId, error)
      stop('The response couldn’t be passed on.')
    })
    .catch((error: unknown) => console.error('[preview] response not ended', preview.sandboxId, error))
  return {
    cancel: () => stop('cancelled'),
    hold: (on: boolean) => void notifyDaemon(preview.sandboxId, 'stream.hold', { id, on }),
  }
}

// ── Our scripts in each page ──

const TAB_SCRIPT = `(() => {
  if (window.parent === window) return
  let last = ''
  const send = () => {
    const links = document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')
    const icon = links.length ? links[links.length - 1].href : location.origin + '/favicon.ico'
    const nav = window.navigation
    const info = {
      source: 'lunal-preview',
      title: document.title,
      icon,
      path: location.pathname + location.search + location.hash,
      back: nav ? nav.canGoBack : history.length > 1,
      forward: nav ? nav.canGoForward : true,
    }
    const text = JSON.stringify(info)
    if (text === last) return
    last = text
    window.parent.postMessage(info, '*')
  }
  // The browser view's back and forward buttons.
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !event.data || event.data.source !== 'lunal-browser') return
    if (event.data.action === 'back') history.back()
    else if (event.data.action === 'forward') history.forward()
  })
  document.addEventListener('DOMContentLoaded', send)
  window.addEventListener('load', send)
  setInterval(send, 1000)
  send()
})()`
const CHII_TARGET = readFileSync(CHII_TARGET_JS)
const DEVTOOLS_PATH = /^\/__lunal\/devtools\/([A-Za-z0-9_-]{32})\/(target\.js|proxy|target\/([A-Za-z0-9_-]{1,64}))$/

const scriptTags = (sandboxId: string) =>
  `<script src="/__lunal/tab.js"></script><script src="/__lunal/devtools/${devtoolsToken(sandboxId)}/target.js"></script>`

/** Puts our scripts at the top of a page's <head> (or of the page). */
export const withScripts = (html: string, tags: string) => {
  const head = /<head(\s[^>]*)?>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length)
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  return doctype ? doctype[0] + tags + html.slice(doctype[0].length) : tags + html
}

const page = (res: ServerResponse, status: number, title: string, detail: string, retry = false) => {
  if (res.headersSent) return void res.destroy()
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${retry ? '<meta http-equiv="refresh" content="3">' : ''}` +
      `<body style="font:14px system-ui;padding:32px;color:#555"><h2 style="color:#111">${title}</h2><p>${detail}</p></body>`,
  )
}

const outgoingHeaders = (head: HttpResponseHead, port: number) => {
  // No prototype: a header can be called `constructor`.
  const headers = Object.create(null) as Record<string, string | string[]>
  for (const [rawName, value] of head.headers) {
    const name = rawName.toLowerCase()
    if (HOP_BY_HOP.includes(name)) continue
    const next = wireText(name === 'location' ? localLocation(value, port) : value, name)
    if (next === null) continue
    const existing = headers[name]
    headers[name] = existing === undefined ? next : [...(Array.isArray(existing) ? existing : [existing]), next]
  }
  return headers
}

/** The DevTools agent asking for a stylesheet or script's source: only from this preview. */
const serveDevtoolsProxy = (preview: Preview, req: IncomingMessage, res: ServerResponse) => {
  const target = new URL(req.url ?? '/', 'http://preview').searchParams.get('url') ?? ''
  let path: string
  try {
    const url = new URL(target)
    if (previewLabel(url.host)?.label !== preview.label) return void res.writeHead(403).end()
    path = `${url.pathname}${url.search}`
  } catch {
    return void res.writeHead(400).end()
  }
  const request = requestLocal(
    preview,
    {
      method: 'GET',
      path,
      headers: [
        ['host', `localhost:${preview.port}`],
        ['accept-encoding', 'identity'],
      ],
    },
    {
      head: (head) => {
        const type = [outgoingHeaders(head, preview.port)['content-type']].flat()[0]
        res.writeHead(head.status, { 'access-control-allow-origin': '*', ...(type ? { 'content-type': type } : {}) })
      },
      data: (chunk) => {
        res.write(chunk, queue.taken)
        queue.wrote()
        if (!queue.fits()) request.cancel()
      },
      end: (error) => {
        if (!error) return void res.end()
        if (res.headersSent) return void res.destroy()
        res.writeHead(502).end()
      },
    },
  )
  const queue = openQueue(preview.sandboxId, () => res.writableLength, request.hold)
  res.on('close', () => {
    queue.close()
    request.cancel()
  })
}

/** The desktop's viewer's files being fetched from a sandbox: whoever asks for one meanwhile waits for it too. */
const fetching = new Map<string, Promise<ViewerFile | null>>()

/** A file of the desktop's viewer from a sandbox, to keep. Null when it has another one, or can't be asked. */
const fetchViewerFile = (preview: Preview, name: string) => {
  const key = `${preview.sandboxId}/${name}`
  const inflight = fetching.get(key)
  if (inflight) return inflight
  const job = new Promise<Buffer | null>((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let ok = false
    const request = requestLocal(
      preview,
      {
        method: 'GET',
        path: `/${name}`,
        headers: [
          ['host', `localhost:${preview.port}`],
          ['authorization', desktopAuthorization(preview.sandboxId)],
        ],
      },
      {
        head: ({ status }) => (ok = status === 200),
        data: (chunk) => {
          size += chunk.length
          if (size <= MAX_VIEWER_FILE_BYTES) return void chunks.push(chunk)
          request.cancel()
          resolve(null)
        },
        end: (error) => resolve(ok && !error ? Buffer.concat(chunks) : null),
      },
    )
  })
    .then((body) => body && keepViewerFile(name, body))
    .finally(() => fetching.delete(key))
  fetching.set(key, job)
  return job
}

/** Handles a request if it's for a preview host. Returns false otherwise. */
export const handlePreviewRequest = (req: IncomingMessage, res: ServerResponse) => {
  const preview = previewLabel(req.headers.host)
  if (!preview) return false

  void (async () => {
    let path = req.url ?? '/'
    const desktop = preview.port === DESKTOP_PORT
    let authorization: string | undefined
    if (desktop) {
      const access = isSharedViewerFile(path) ? { path, authorization: '' } : authorizeDesktopRequest(preview.sandboxId, req.url)
      if (!access) return page(res, 403, 'Link expired', 'Open the desktop again from the task.')
      path = access.path
      authorization = access.authorization
      const name = viewerFileName(path)
      if (name) {
        const file =
          keptViewerFile(name) ?? ((await reach(preview.sandboxId).catch(() => false)) ? await fetchViewerFile(preview, name) : null)
        if (!file) return page(res, 502, 'Desktop unavailable', 'The desktop’s viewer didn’t load. Open the desktop again from the task.')
        const { headers, body } = viewerResponse(name, file, req.headers['accept-encoding'])
        res.writeHead(200, headers)
        return void res.end(req.method === 'HEAD' ? undefined : body)
      }
      path = pathInSandbox(path)
    }
    const bare = path.split('?')[0]!
    if (!desktop && req.method === 'GET' && bare === '/__lunal/tab.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=3600' })
      return void res.end(TAB_SCRIPT)
    }
    const devtools = desktop ? null : DEVTOOLS_PATH.exec(bare)
    if (devtools) {
      if (devtools[1] !== devtoolsToken(preview.sandboxId)) return void res.writeHead(404).end()
      if (devtools[2] === 'target.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=3600' })
        return void res.end(CHII_TARGET)
      }
      if (devtools[2] === 'proxy') {
        if (!(await reach(preview.sandboxId).catch(() => false))) return void res.writeHead(502).end()
        if (res.destroyed) return
        return serveDevtoolsProxy(preview, req, res)
      }
      return void res.writeHead(404).end()
    }

    try {
      if (!(await reach(preview.sandboxId))) return page(res, 404, 'Preview not found', 'This sandbox no longer exists.')
    } catch {
      return page(res, 502, 'Preview unavailable', 'The sandbox isn’t reachable. It may have stopped; send a message to start it again.')
    }
    const body = await readBody(req).catch(() => null)
    if (body === null) return page(res, 413, 'Request too large', 'Requests to a preview can be up to 10 MB.')
    // The browser left meanwhile: its going has been and gone, and nothing would end the request.
    if (res.destroyed) return

    // A page load: asked for uncompressed, so our scripts can go in.
    // The browser view frames the page, so a load is an iframe's as often as a tab's (and old browsers don't say).
    const dest = req.headers['sec-fetch-dest']
    const document =
      !desktop &&
      req.method === 'GET' &&
      (dest === 'document' || dest === 'iframe' || dest === 'frame' || (!dest && String(req.headers.accept ?? '').includes('text/html')))
    const headers = localHeaders(req.headers, preview.port).filter(
      ([name]) => !(document && name === 'accept-encoding') && !(desktop && name === 'authorization'),
    )
    if (document) headers.push(['accept-encoding', 'identity'])
    if (authorization) headers.push(['authorization', authorization])

    let inject = false
    const held: Buffer[] = []
    let heldSize = 0
    let outHeaders: Record<string, string | string[]> = {}
    let status = 502
    let reason: string | undefined
    const request = requestLocal(
      preview,
      { method: req.method ?? 'GET', path, headers, body },
      {
        head: (head) => {
          status = head.status
          outHeaders = outgoingHeaders(head, preview.port)
          const type = String(outHeaders['content-type'] ?? '').toLowerCase()
          const encoding = String(outHeaders['content-encoding'] ?? 'identity').toLowerCase()
          // Keep the original length for bodyless responses and the exact byte range for partial pages.
          const canInject = status >= 200 && ![204, 205, 206, 304].includes(status)
          inject =
            document &&
            canInject &&
            type.startsWith('text/html') &&
            encoding === 'identity' &&
            Number(outHeaders['content-length'] ?? 0) <= MAX_INJECT_BYTES
          reason = wireText(head.statusText) || undefined
          if (!inject) res.writeHead(status, reason, outHeaders)
        },
        data: (chunk) => {
          if (inject) {
            held.push(chunk)
            heldSize += chunk.length
            if (heldSize > MAX_INJECT_BYTES) {
              // Too large for our scripts after all: what came so far goes out, and the rest as it comes.
              inject = false
              heldSize = 0
              res.writeHead(status, reason, outHeaders)
              res.write(Buffer.concat(held.splice(0)), queue.taken)
            }
          } else res.write(chunk, queue.taken)
          if (!inject) queue.wrote()
          if (!queue.fits()) request.cancel()
        },
        end: (error) => {
          if (error && !res.headersSent) {
            const refused = error.includes('refused')
            return page(
              res,
              502,
              refused ? `Nothing is running on port ${preview.port}` : 'Preview unavailable',
              refused
                ? `Start your server in the Terminal, listening on port ${preview.port}. This page reloads by itself.`
                : 'Couldn’t reach the server in the sandbox.',
              refused,
            )
          }
          if (error) return void res.destroy()
          if (inject) {
            const html = Buffer.concat(held.splice(0))
            heldSize = 0
            const out = Buffer.from(withScripts(html.toString('utf8'), scriptTags(preview.sandboxId)))
            delete outHeaders['content-length']
            res.writeHead(status, { ...outHeaders, 'content-length': String(out.length) })
            return void res.end(out)
          }
          res.end()
        },
      },
    )
    // Until the browser has it all, or has gone: a response that ended can still have most of it waiting here.
    const queue = openQueue(preview.sandboxId, () => heldSize + res.writableLength, request.hold)
    res.on('close', () => {
      queue.close()
      request.cancel()
    })
  })().catch(() => page(res, 502, 'Preview unavailable', 'Something went wrong reaching the sandbox.'))
  return true
}

// ── WebSockets (hot reload, the DevTools agent) ──

/** The protocol the sandbox's server picked, per upgrade, for the handshake back to the browser. */
const chosenProtocol = new WeakMap<IncomingMessage, string>()
const sockets = new WebSocketServer({
  noServer: true,
  maxPayload: 32 * 1024 * 1024,
  handleProtocols: (_protocols, req) => chosenProtocol.get(req) || false,
})

const reject = (socket: Duplex, status: string) => {
  socket.write(`HTTP/1.1 ${status}\r\n\r\n`)
  socket.destroy()
}

let devtoolsServer: ReturnType<typeof createDevtoolsServer> | null = null
/** Where DevTools page agents' connections go (set at startup). */
export const usePreviewDevtools = (server: ReturnType<typeof createDevtoolsServer>) => {
  devtoolsServer = server
}

/** Waiting to go out to a slow browser, before its sandbox is held back too. */
const MAX_WAITING_BYTES = 1024 * 1024

/** Joins a browser's socket to the connection its sandbox opened for it: each message as it is, and one's end is the other's. */
const join = (browser: WebSocket, link: WebSocket) => {
  const caughtUp = () => {
    if (link.isPaused && browser.bufferedAmount < MAX_WAITING_BYTES / 2) link.resume()
  }
  link.on('message', (data: RawData, binary) => {
    if (browser.readyState !== browser.OPEN) return
    browser.send(data, { binary }, caughtUp)
    if (browser.bufferedAmount > MAX_WAITING_BYTES) link.pause()
  })
  link.on('close', (code, reason) => {
    const end = previewClose(code, reason.toString(), 1011)
    browser.close(end.code, end.reason)
  })
  browser.on('message', (data: RawData, binary) => link.readyState === link.OPEN && link.send(data, { binary }))
  browser.on('close', () => {
    // A paused one would never read the other side's goodbye.
    link.resume()
    link.close()
  })
  link.resume()
}

/** Forwards a WebSocket if it's for a preview host. Returns false otherwise. */
export const handlePreviewUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const preview = previewLabel(req.headers.host)
  if (!preview) return false
  let path = req.url ?? '/'
  const desktop = preview.port === DESKTOP_PORT
  let { port } = preview
  let authorization: string | undefined
  if (desktop) {
    const access = authorizeDesktopRequest(preview.sandboxId, req.url)
    if (!access) {
      reject(socket, '403 Forbidden')
      return true
    }
    if (access.path === ECHO_PATH) {
      // The way the desktop's stream takes, to its other end and back.
      port = DAEMON_TERMINAL_PORT
      path = DAEMON_ECHO_PATH
    } else {
      path = access.path
      authorization = access.authorization
    }
  }

  const devtools = desktop ? null : DEVTOOLS_PATH.exec(path.split('?')[0]!)
  if (devtools) {
    if (devtools[1] !== devtoolsToken(preview.sandboxId) || !devtools[3] || !devtoolsServer) reject(socket, '404 Not Found')
    else devtoolsServer.connectTarget(req, socket, head, devtools[1], devtools[3])
    return true
  }

  // Until the upgrade succeeds, ws has no listeners on the browser connection.
  const abandon = () => socket.destroy()
  socket.once('end', abandon).once('error', abandon)
  void (async () => {
    try {
      if (!(await reach(preview.sandboxId))) return reject(socket, '404 Not Found')
    } catch {
      return reject(socket, '502 Bad Gateway')
    }
    if (socket.destroyed) return
    const id = randomUUID()
    let browser: WebSocket | null = null
    let closed: { code: number; reason?: string } | null = null
    const pending: { bytes: Uint8Array; binary: boolean }[] = []
    let pendingBytes = 0
    const queue = openQueue(
      preview.sandboxId,
      () => pendingBytes + (browser?.bufferedAmount ?? 0),
      (on) => void notifyDaemon(preview.sandboxId, 'stream.hold', { id, on }),
    )
    socket.once('close', queue.close)
    const unsubscribe = subscribe(preview.sandboxId, id, (event, data) => {
      if (event === 'ws.message') {
        const bytes = payloadBytes(data?.data)
        if (!bytes) return
        const binary = data?.binary === true
        if (!browser) {
          pendingBytes += bytes.length
          if (pendingBytes > MAX_QUEUED_BYTES) return abandon()
          return void pending.push({ bytes, binary })
        }
        if (browser.readyState !== browser.OPEN) return
        browser.send(bytes, { binary }, queue.taken)
        queue.wrote()
        // A close would wait behind all of it.
        if (!queue.fits()) browser.terminate()
      } else if (event === 'ws.close' || event === 'disconnect') {
        unsubscribe()
        closed = previewClose(data?.code, data?.reason, 1011)
        browser?.close(closed.code, closed.reason)
      }
    })
    const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    // The desktop's picture gets a connection of its own: on the shared one, it and everything else wait for each other.
    const offer = desktop ? offerLink(preview.sandboxId) : null
    const cancelOpen = () => {
      unsubscribe()
      if (!closed) notifyDaemon(preview.sandboxId, 'ws.close', { id, code: 1000 })
    }
    socket.once('close', cancelOpen)
    let opened: { protocol: string; linked?: boolean }
    try {
      opened = await callDaemon(
        preview.sandboxId,
        'ws.open',
        {
          id,
          port,
          path,
          headers: [
            ...localHeaders(req.headers, port).filter(([name]) => !name.startsWith('sec-websocket') && name !== 'authorization'),
            ...(authorization ? ([['authorization', authorization]] as HeaderList) : []),
          ],
          protocols,
          ...(offer && { link: offer.token }),
        },
        { timeoutMs: 15_000 },
      )
    } catch {
      offer?.take(false)
      if (!socket.destroyed) reject(socket, '502 Bad Gateway')
      return
    }
    const linked = opened?.linked === true
    const link = offer?.take(linked && !socket.destroyed) ?? null
    if (socket.destroyed) return
    if (linked) unsubscribe()
    if (linked && !link) return reject(socket, '502 Bad Gateway')
    if (protocols.includes(opened?.protocol)) chosenProtocol.set(req, opened.protocol)
    let accepted = false
    sockets.handleUpgrade(req, socket, head, (ws) => {
      accepted = true
      socket.off('close', cancelOpen).off('end', abandon).off('error', abandon)
      browser = ws
      ws.on('error', () => ws.terminate())
      pendingBytes = 0
      for (const { bytes, binary } of pending.splice(0)) ws.send(bytes, { binary }, queue.taken)
      queue.wrote()
      if (closed && !link) return ws.close(closed.code, closed.reason)
      let activeAt = Date.now()
      if (link) join(ws, link)
      ws.on('message', (data: RawData, isBinary) => {
        const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
        // Opening the socket counted as use; so does working on the desktop through it.
        if (desktop && isDesktopInput(bytes) && Date.now() - activeAt >= DESKTOP_ACTIVE_EVERY_MS) {
          activeAt = Date.now()
          void reach(preview.sandboxId).catch(() => {})
        }
        if (link) return
        const result = sendDaemonWsMessage(preview.sandboxId, id, bytes, isBinary)
        if (result === 'too_large') ws.close(1009, 'Preview message too large')
        if (result === 'disconnected') ws.close(1011, 'The sandbox disconnected')
      })
      if (link) return
      ws.on('close', (code, reason) => {
        unsubscribe()
        if (!closed) notifyDaemon(preview.sandboxId, 'ws.close', { id, ...previewClose(code, reason.toString(), 1000) })
      })
    })
    // Not a WebSocket after all, or gone: the rest ends with its connection.
    if (!accepted) link?.terminate()
  })().catch((error: unknown) => {
    console.error('[preview] socket not opened', preview.sandboxId, error)
    socket.destroy()
  })
  return true
}
