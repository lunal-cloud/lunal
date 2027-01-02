import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { IncomingMessage } from 'node:http'
import { dirname, join } from 'node:path'
import type { Duplex } from 'node:stream'
import cors from 'cors'
import express, { Router } from 'express'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { env } from '../config/env.js'
import { DESKTOP_ORIGIN, isAllowedOrigin } from '../lib/origins.js'

/*
 * DevTools for previews, built on Chii's two front-end pieces:
 *
 *   page in the preview ── target.js ──▶ <preview origin>/__lunal/devtools/<token>/target/<id>  (WebSocket)
 *   DevTools panel (Chii's front_end, at /api/devtools/ui/<version>/) ──▶ /api/devtools/<token>/client/<id>?target=<page id>
 *
 * and this relay passing messages between them. Chii's own server isn't used:
 * it lists every page to anyone and has an open fetch proxy.
 *
 * The preview gateway adds target.js to each page and serves the page's end
 * on the preview's own origin, where only that sandbox's token is accepted.
 * <token> (see devtoolsToken) scopes everything: pages and panels only meet
 * under the same token, and only the sandbox's owner is ever given it.
 */

const chiiPublic = join(dirname(createRequire(import.meta.url).resolve('chii/package.json')), 'public')

const TOKEN = /^[A-Za-z0-9_-]{32}$/
const CLIENT_PATH = /^\/api\/devtools\/([A-Za-z0-9_-]{32})\/client\/([A-Za-z0-9_-]{1,64})$/
const MAX_PAGES_PER_TOKEN = 10
const MAX_PAGES = 1000
/** DevTools traffic carries screenshots and whole DOM trees. */
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024

interface Page {
  id: string
  url: string
  title: string
  connectedAt: number
  socket: WebSocket
  clients: Set<WebSocket>
}

const pages = new Map<string, Map<string, Page>>()
let pageCount = 0
const reject = (socket: Duplex, status: string) => {
  socket.write(`HTTP/1.1 ${status}\r\n\r\n`)
  socket.destroy()
}

const send = (socket: WebSocket, data: RawData, isBinary: boolean) => {
  if (socket.readyState === socket.OPEN) socket.send(data, { binary: isBinary })
}

const connectPage = (token: string, id: string, socket: WebSocket, query: URLSearchParams) => {
  const forToken = pages.get(token) ?? new Map<string, Page>()
  // A reload reconnects with the same id: the new connection replaces the old.
  forToken.get(id)?.socket.close(1000, 'replaced')
  if (!forToken.has(id) && (forToken.size >= MAX_PAGES_PER_TOKEN || pageCount >= MAX_PAGES)) {
    socket.close(1013, 'too many pages')
    return
  }
  const page: Page = {
    id,
    url: (query.get('url') ?? '').slice(0, 2048),
    title: (query.get('title') ?? '').slice(0, 256),
    connectedAt: Date.now(),
    socket,
    clients: new Set(),
  }
  if (!forToken.has(id)) pageCount++
  forToken.set(id, page)
  pages.set(token, forToken)

  socket.on('message', (data, isBinary) => {
    for (const client of page.clients) send(client, data, isBinary)
  })
  socket.on('close', () => {
    for (const client of page.clients) client.close(1000, 'page closed')
    if (forToken.get(id) !== page) return // replaced by a reconnect
    forToken.delete(id)
    pageCount--
    if (!forToken.size) pages.delete(token)
  })
  socket.on('error', () => socket.terminate())
}

const connectClient = (token: string, socket: WebSocket, query: URLSearchParams) => {
  const page = pages.get(token)?.get(query.get('target') ?? '')
  if (!page) {
    socket.close(1008, 'no such page')
    return
  }
  page.clients.add(socket)
  socket.on('message', (data, isBinary) => send(page.socket, data, isBinary))
  socket.on('close', () => page.clients.delete(socket))
  socket.on('error', () => socket.terminate())
}

/** Where Chii's page agent is, for the preview gateway to serve. */
export const CHII_TARGET_JS = join(chiiPublic, 'target.js')

/** DevTools WebSockets. */
export const createDevtoolsServer = () => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })

  /** A panel connecting (from our web app). Returns false for upgrades on other paths. */
  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = URL.parse(req.url ?? '/', 'http://localhost')
    const match = url && CLIENT_PATH.exec(url.pathname)
    if (!match) return false
    const [, token] = match as unknown as [string, string, string]
    const origin = req.headers.origin
    const host = req.headers.host
    const ours = !!origin && (isAllowedOrigin(origin) || (!!host && URL.parse(origin)?.host === host))
    if (!ours) {
      reject(socket, '403 Forbidden')
      return true
    }
    wss.handleUpgrade(req, socket, head, (ws) => connectClient(token, ws, url.searchParams))
    return true
  }

  /** A preview page's agent connecting; the gateway has checked the token is its sandbox's. */
  const connectTarget = (req: IncomingMessage, socket: Duplex, head: Buffer, token: string, id: string) => {
    if (!TOKEN.test(token) || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return reject(socket, '404 Not Found')
    const url = new URL(req.url ?? '/', 'http://localhost')
    wss.handleUpgrade(req, socket, head, (ws) => connectPage(token, id, ws, url.searchParams))
  }

  return { wss, handleUpgrade, connectTarget }
}

/** Static files and the small HTTP API. Mounted before the app's other /api middleware. */
export const devtoolsRouter = Router()

// The panel is framed by the web app; the page agent is loaded by preview pages.
devtoolsRouter.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${[...env.WEB_ORIGINS, DESKTOP_ORIGIN].join(' ')}`)
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  next()
})

/*
 * Chii's DevTools, patched where it would act on a browser window it doesn't
 * have. Each change hands the action to the web app (DevTools' parent frame)
 * with postMessage({ source: 'lunal-devtools', ... }), and listens for the
 * app's state with { source: 'lunal', ... }:
 *
 * - Device toolbar button: normally Chii's "screencast", screenshots of the
 *   page painted inside DevTools. Now it toggles the preview's device mode.
 * - Dock side (⋮ menu): hidden outside Chrome. Now shown, and the web app
 *   moves the panel (bottom / right / left, or a separate window).
 * - Close (×): closes the panel.
 */
const TO_PARENT = 'window.parent.postMessage'
const FROM_PARENT = (type: string, body: string) =>
  `window.addEventListener("message",e=>{const d=e.data;e.source===window.parent&&d&&d.source==="lunal"&&d.type==="${type}"&&(${body})})`
const DEVTOOLS_PATCHES: Record<string, [from: string, to: string][]> = {
  'panels/screencast/screencast.js': [
    [
      'this.toggleButton.setToggled(this.enabledSetting.get()),this.toggleButton.setEnabled(!1)',
      'this.enabledSetting.set(!1),this.toggleButton.setToggled(!1),this.toggleButton.setEnabled(!0),' +
        FROM_PARENT('device-mode', 'this.toggleButton.setToggled(!!d.enabled)'),
    ],
    [
      'toggleButtonClicked(){const e=!this.toggleButton.toggled();this.enabledSetting.set(e),this.onScreencastEnabledChanged()}',
      `toggleButtonClicked(){const e=!this.toggleButton.toggled();this.toggleButton.setToggled(e),${TO_PARENT}({source:"lunal-devtools",type:"device-mode",enabled:e},"*")}`,
    ],
    // Chii disables the button until a page connects; it doesn't need one.
    ['this.toggleButton.setEnabled(!0),this.screencastView=new m(t)', 'this.screencastView=new m(t)'],
  ],
  'entrypoints/main/main.js': [['DockController.instance({forceNew:!0,canDock:S})', 'DockController.instance({forceNew:!0,canDock:!0})']],
  'ui/legacy/legacy.js': [
    [
      'this.dispatchEventToListeners("DockSideChanged",t)}',
      `this.dispatchEventToListeners("DockSideChanged",t),${TO_PARENT}({source:"lunal-devtools",type:"dock-side",side:e},"*")}`,
    ],
    [
      'initialize(){this.canDockInternal&&(',
      `initialize(){${FROM_PARENT('dock-side', 'this.setDockSide(d.side)')},this.canDockInternal&&(`,
    ],
    [
      'this.closeButton.addEventListener(Pn.Events.Click,s.InspectorFrontendHost.InspectorFrontendHostInstance.closeWindow.bind(s.InspectorFrontendHost.InspectorFrontendHostInstance))',
      `this.closeButton.addEventListener(Pn.Events.Click,()=>${TO_PARENT}({source:"lunal-devtools",type:"close"},"*"))`,
    ],
  ],
}
const patchedFiles = new Map<string, string>()
for (const [file, patches] of Object.entries(DEVTOOLS_PATCHES)) {
  let source = readFileSync(join(chiiPublic, 'front_end', file), 'utf8')
  for (const [from, to] of patches) {
    if (!source.includes(from)) console.warn(`[devtools] Chii changed: a patch to ${file} no longer applies`)
    source = source.replace(from, to)
  }
  patchedFiles.set(file, source)
}

/**
 * Part of the DevTools URL, so browsers drop cached copies when Chii or our
 * patches change. The web app gets it with each preview.
 */
export const DEVTOOLS_UI_VERSION = createHash('sha256')
  .update(createRequire(import.meta.url)('chii/package.json').version)
  .update([...patchedFiles.values()].join('\n'))
  .digest('hex')
  .slice(0, 12)

for (const [file, source] of patchedFiles) {
  devtoolsRouter.get(`/ui/:version/${file}`, (_req, res) => {
    res.type('text/javascript').setHeader('Cache-Control', 'public, max-age=86400')
    res.send(source)
  })
}
devtoolsRouter.use('/ui/:version', express.static(join(chiiPublic, 'front_end'), { maxAge: '1d', index: false }))

/** The pages connected under a token, newest first. The token is the credential. */
devtoolsRouter.get('/:token/targets', cors({ origin: (o, done) => done(null, !o || isAllowedOrigin(o)) }), (req, res) => {
  const { token } = req.params
  if (!TOKEN.test(token)) return void res.status(404).end()
  res.setHeader('Cache-Control', 'no-store')
  const list = [...(pages.get(token)?.values() ?? [])]
    .sort((a, b) => b.connectedAt - a.connectedAt)
    .map(({ id, url, title, connectedAt }) => ({ id, url, title, connectedAt }))
  res.json({ data: list })
})
