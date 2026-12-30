import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { previewOrigin } from '../src/lib/preview-url.ts'

/* The Linux desktop's viewer, sent from core: taken from a sandbox once, and only when it's the published file. */

vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUnique: async () => ({ userId: 'user', status: 'RUNNING' }) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: vi.fn() }))
vi.mock('../src/services/sandbox-service.ts', () => ({ sandboxToucher: async () => () => {}, withSandboxAwake: vi.fn() }))

/** What the sandbox serves, by path, and what it was asked for. */
const served = new Map<string, string>()
const asked: { path: string; authorization?: string }[] = []
let onEvent: (event: string, data: { id: string; data?: string }) => void
vi.mock('../src/services/daemon-gateway.ts', () => ({
  daemonStatus: () => ({ connected: true }),
  notifyDaemon: vi.fn(),
  onDaemonEvent: vi.fn(),
  followDaemon: (_sandbox: string, listeners: { onEvent: typeof onEvent }) => {
    onEvent = listeners.onEvent
    return () => {}
  },
  callDaemon: async (_sandbox: string, _method: string, request: { id: string; path: string; headers: [string, string][] }) => {
    asked.push({ path: request.path, authorization: Object.fromEntries(request.headers).authorization })
    const body = served.get(request.path)
    if (body !== undefined) onEvent('http.data', { id: request.id, data: Buffer.from(body).toString('base64') })
    onEvent('http.end', { id: request.id })
    return { status: body === undefined ? 404 : 200, statusText: '', headers: [] }
  },
}))

const { handlePreviewRequest } = await import('../src/services/preview-gateway.ts')
const { VIEWER_FILES, VIEWER_PAGE } = await import('../src/services/desktop-viewer.ts')
const { DESKTOP_PORT, desktopAuthorization, desktopLinkPrefix } = await import('../src/services/desktop-access.ts')

const BOX = 'viewerbox1'
const host = new URL(previewOrigin(BOX, DESKTOP_PORT)).host
const server = createServer((req, res) => {
  req.headers.host = host
  if (!handlePreviewRequest(req, res)) res.writeHead(404).end()
})
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
})
afterAll(() => void server.close())
beforeEach(() => {
  served.clear()
  asked.length = 0
})

const get = (path: string, encoding = 'identity') =>
  fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers: { 'accept-encoding': encoding } })
/** Has a file count as the published one. */
const publish = (name: string, body: string) => (VIEWER_FILES[name] = createHash('sha256').update(body).digest('hex'))
const folder = VIEWER_PAGE.slice(0, VIEWER_PAGE.lastIndexOf('/'))

test('a file comes from the sandbox once, then from here, for browsers to keep', async () => {
  const script = 'console.log("viewer")'.repeat(50)
  publish('assets/one.js', script)
  served.set('/assets/one.js', script)
  const first = await get(`/_desktop${folder}/assets/one.js`)
  expect(await first.text()).toBe(script)
  expect(first.headers.get('cache-control')).toContain('immutable')
  expect(asked).toEqual([{ path: '/assets/one.js', authorization: desktopAuthorization(BOX) }])
  served.clear()
  const again = await get(`/_desktop${folder}/assets/one.js`, 'gzip')
  expect(again.headers.get('content-encoding')).toBe('gzip')
  expect(Number(again.headers.get('content-length'))).toBeLessThan(script.length)
  expect(await again.text()).toBe(script)
  expect(asked).toHaveLength(1)
})

test('one that isn’t the published file is never sent, or kept', async () => {
  publish('assets/two.js', 'the real one')
  served.set('/assets/two.js', 'steal()')
  expect((await get(`/_desktop${folder}/assets/two.js`)).status).toBe(502)
  served.set('/assets/two.js', 'the real one')
  expect(await (await get(`/_desktop${folder}/assets/two.js`)).text()).toBe('the real one')
})

test('the page needs a ticket, isn’t kept, and asks for its files where browsers can keep them', async () => {
  const page = '<script src="./assets/one.js"></script>'
  publish('vnc.html', page)
  served.set('/vnc.html', page)
  expect((await get(`/_desktop${VIEWER_PAGE}`)).status).toBe(403)
  expect((await get(VIEWER_PAGE)).status).toBe(403)
  const prefix = desktopLinkPrefix('user', BOX)
  const response = await get(`${prefix}${VIEWER_PAGE}?autoconnect=1`)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.text()).toBe(`<script src="/_desktop${folder}/assets/one.js"></script>`)
})

test('what isn’t kept here comes from the sandbox, as before', async () => {
  const prefix = desktopLinkPrefix('user', BOX)
  served.set('/app/locale/de.json', '{"a":1}')
  expect(await (await get(`${prefix}${folder}/app/locale/de.json`)).text()).toBe('{"a":1}')
  served.set('/vnc.html', 'an older one')
  expect(await (await get(`${prefix}/vnc.html`)).text()).toBe('an older one')
  expect((await get(`/_desktop${folder}/app/locale/de.json`)).status).toBe(403)
})
