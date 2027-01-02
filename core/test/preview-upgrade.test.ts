import { once } from 'node:events'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { previewOrigin } from '../src/lib/preview-url.ts'
import { desktopAuthorization, desktopLinkPrefix, DESKTOP_PORT } from '../src/services/desktop-access.ts'
import { closePreviewSockets, handlePreviewUpgrade } from '../src/services/preview-gateway.ts'

const { notify, unsubscribe, open, offerLink } = vi.hoisted(() => ({
  notify: vi.fn(),
  unsubscribe: vi.fn(),
  open: vi.fn(),
  offerLink: vi.fn(),
}))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUnique: async () => ({ userId: 'user', status: 'RUNNING' }) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: vi.fn() }))
vi.mock('../src/services/sandbox-service.ts', () => ({ sandboxToucher: async () => () => {}, withSandboxAwake: vi.fn() }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  daemonStatus: () => ({ connected: true }),
  followDaemon: () => unsubscribe,
  callDaemon: open,
  notifyDaemon: notify,
  offerLink,
  sendDaemonWsMessage: vi.fn(),
}))

const authHeader = (headers: unknown) => {
  const list = headers as [string, string][]
  return list.find(([name]) => name === 'authorization')?.[1]
}

test('a browser that leaves during the handshake cancels its pending preview socket', async () => {
  const sandbox = 'abcdefgh12'
  const req = { url: '/', headers: { host: new URL(previewOrigin(sandbox, 3000)).host } } as IncomingMessage
  const socket = new PassThrough()
  const pending = Promise.withResolvers<{ protocol: string }>()
  const started = Promise.withResolvers<string>()
  open.mockImplementationOnce((_sandbox, _method, { id }) => {
    started.resolve(id)
    return pending.promise
  })
  expect(handlePreviewUpgrade(req, socket, Buffer.alloc(0))).toBe(true)
  const id = await started.promise
  const closed = once(socket, 'close')
  socket.destroy()
  await closed
  pending.resolve({ protocol: '' })
  await pending.promise
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(notify).toHaveBeenCalledWith(sandbox, 'ws.close', expect.objectContaining({ id }))
})

test('a non-desktop WebSocket upgrade forwards the browser Authorization header', async () => {
  const sandbox = 'abcdefgh12'
  const browserAuth = 'Bearer preview-ws'
  const req = {
    url: '/ws',
    headers: { host: new URL(previewOrigin(sandbox, 3000)).host, authorization: browserAuth },
  } as IncomingMessage
  const socket = new PassThrough()
  const headers = Promise.withResolvers<[string, string][]>()
  open.mockImplementationOnce((_id, _method, params) => {
    headers.resolve(params.headers as [string, string][])
    return Promise.resolve({ protocol: '' })
  })
  expect(handlePreviewUpgrade(req, socket, Buffer.alloc(0))).toBe(true)
  expect(authHeader(await headers.promise)).toBe(browserAuth)
})

test('a desktop WebSocket upgrade replaces Authorization with the desktop ticket', async () => {
  const sandbox = 'abcdefgh12'
  const expected = desktopAuthorization(sandbox)
  const prefix = desktopLinkPrefix('user', sandbox)
  const req = {
    url: `${prefix}/websockify`,
    headers: {
      host: new URL(previewOrigin(sandbox, DESKTOP_PORT)).host,
      authorization: 'Bearer from-browser',
    },
  } as IncomingMessage
  const socket = new PassThrough()
  offerLink.mockReturnValueOnce({ token: 'link', take: () => null })
  const headers = Promise.withResolvers<[string, string][]>()
  open.mockImplementationOnce((_id, _method, params) => {
    headers.resolve(params.headers as [string, string][])
    return Promise.resolve({ protocol: '', linked: false })
  })
  expect(handlePreviewUpgrade(req, socket, Buffer.alloc(0))).toBe(true)
  expect(authHeader(await headers.promise)).toBe(expected)
})

const previewHttp = createServer()
previewHttp.on('upgrade', (req, socket, head) => {
  if (!handlePreviewUpgrade(req, socket, head)) socket.destroy()
})
let previewBase = ''
afterEach(() => {
  open.mockReset()
  offerLink.mockReset()
})

test('closePreviewSockets closes connected preview WebSocket clients', async () => {
  if (!previewBase) {
    await new Promise<void>((done) => previewHttp.listen(0, '127.0.0.1', done))
    previewBase = `ws://127.0.0.1:${(previewHttp.address() as AddressInfo).port}`
  }
  const sandbox = 'abcdefgh12'
  open.mockImplementationOnce(async () => ({ protocol: '' }))
  const closed = new Promise<{ code: number; reason: string }>((resolve, reject) => {
    const browser = new WebSocket(`${previewBase}/`, { headers: { host: new URL(previewOrigin(sandbox, 3000)).host } })
    browser.on('error', reject)
    browser.on('open', () => closePreviewSockets())
    browser.on('close', (code, reason) => resolve({ code, reason: reason.toString() }))
  })
  expect(await closed).toEqual({ code: 1001, reason: 'shutting down' })
})
