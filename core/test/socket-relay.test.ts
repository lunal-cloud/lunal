import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  DAEMON_ECHO_PATH,
  DAEMON_PATH,
  DAEMON_SOCKET_PATH,
  DAEMON_TERMINAL_PORT,
  decodeDaemonFrame,
  encodeWsMessage,
  PROTOCOL_VERSION,
} from '@lunal/shared'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'

/* A browser's WebSocket through core to a daemon, over real sockets: the desktop's picture and a dev server's hot reload. */

const box = 'relaysandbox1'
const touch = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: { sandbox: { findUnique: async () => ({ id: 'relaysandbox1', status: 'RUNNING', tokenVersion: 1, userId: 'u' }) } },
}))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: async () => {} }))
vi.mock('../src/services/devtools-service.ts', () => ({ DEVTOOLS_UI_VERSION: '1', CHII_TARGET_JS: new URL(import.meta.url) }))
vi.mock('../src/services/sandbox-service.ts', () => ({
  sandboxToucher: async () => touch,
  withSandboxAwake: (_user: string, _id: string, _ms: number, fn: () => unknown) => fn(),
}))
const { daemonToken } = await import('../src/lib/crypto.ts')
const { previewOrigin } = await import('../src/lib/preview-url.ts')
const { disconnectDaemon, followDaemon, handleDaemonUpgrade, waitForDaemon } = await import('../src/services/daemon-gateway.ts')
const { desktopLinkPrefix, DESKTOP_PORT } = await import('../src/services/desktop-access.ts')
const { handlePreviewUpgrade, serveSandboxActivity } = await import('../src/services/preview-gateway.ts')

test('stopping immediately cancels the queued disconnect for a missing daemon', async () => {
  const onDisconnect = vi.fn()
  const stop = followDaemon('missing', { onEvent: vi.fn(), onDisconnect })
  stop()
  await Promise.resolve()
  expect(onDisconnect).not.toHaveBeenCalled()
})

test('a missing daemon reports a disconnect to an active listener', async () => {
  const onDisconnect = vi.fn()
  followDaemon('missing', { onEvent: vi.fn(), onDisconnect })
  await Promise.resolve()
  expect(onDisconnect).toHaveBeenCalledTimes(1)
})

const http = createServer()
http.on(
  'upgrade',
  (req, socket, head) => handleDaemonUpgrade(req, socket, head) || handlePreviewUpgrade(req, socket, head) || socket.destroy(),
)
let base = ''
let daemon: WebSocket
let welcome: Record<string, unknown> | null = null
interface Opening {
  id: string
  port: number
  path: string
  headers: [string, string][]
  link?: string
}
/** What it was last asked to open. */
let asked!: Opening
/** What the stand-in daemon does once a socket is open through it. */
let opened: (id: string) => void = () => {}
/** How it gives a socket a connection of its own, when it's one that does. */
let linking: ((token: string) => Promise<void>) | null = null

beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
  base = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`
  daemon = new WebSocket(base + DAEMON_PATH)
  daemon.on('open', () =>
    daemon.send(
      JSON.stringify({ type: 'hello', token: daemonToken(box, 1), protocol: PROTOCOL_VERSION, version: 'test', binaryPreview: true }),
    ),
  )
  daemon.on('message', (raw: Buffer, binary) => {
    if (binary) return
    const message = JSON.parse(raw.toString()) as { type: string; id: string; method: string; params: Opening }
    if (message.type === 'welcome') welcome = message as never
    if (message.type !== 'request' || message.method !== 'ws.open') return
    asked = message.params
    void (async () => {
      const linked = !!linking && !!message.params.link
      if (linked) await linking!(message.params.link!)
      daemon.send(JSON.stringify({ type: 'response', id: message.id, ok: true, result: { protocol: '', linked } }))
      opened(message.params.id)
    })()
  })
  expect(await waitForDaemon(box, 5000)).toBe(true)
})
afterAll(() => {
  daemon.terminate()
  http.close()
})

/** The first `count` messages a browser gets on a socket to the sandbox. */
const received = (count: number) =>
  new Promise<{ data: Buffer; binary: boolean }[]>((resolve, reject) => {
    const messages: { data: Buffer; binary: boolean }[] = []
    const browser = new WebSocket(`${base}/`, { headers: { host: new URL(previewOrigin(box, 5173)).host } })
    browser.on('error', reject)
    browser.on('message', (data: Buffer, binary) => {
      if (messages.push({ data, binary }) < count) return
      browser.terminate()
      resolve(messages)
    })
  })

const picture = Buffer.from([0, 255, 1, 128])

test('messages reach the browser as the server sent them, in binary frames', async () => {
  opened = (id) => {
    daemon.send(encodeWsMessage(id, picture, true))
    daemon.send(encodeWsMessage(id, Buffer.from('héllo'), false))
  }
  expect(await received(2)).toEqual([
    { data: picture, binary: true },
    { data: Buffer.from('héllo'), binary: false },
  ])
  expect(welcome).toMatchObject({ binaryPreview: true })
})

test('and in base64 from a daemon that predates them', async () => {
  opened = (id) => {
    const event = (data: Buffer, binary: boolean) =>
      daemon.send(JSON.stringify({ type: 'event', event: 'ws.message', data: { id, data: data.toString('base64'), binary } }))
    event(picture, true)
    event(Buffer.from('héllo'), false)
  }
  expect(await received(2)).toEqual([
    { data: picture, binary: true },
    { data: Buffer.from('héllo'), binary: false },
  ])
})

test('using the desktop keeps its sandbox up; a viewer left open doesn’t', async () => {
  const clock = vi.spyOn(Date, 'now')
  const later = (ms: number) => clock.mockReturnValue(performance.timeOrigin + performance.now() + ms)
  const got = vi.fn()
  daemon.on('message', (raw: Buffer, binary) => binary && decodeDaemonFrame(raw)?.kind === 'ws.message' && got())
  opened = () => {}
  const browser = new WebSocket(`${base}${desktopLinkPrefix('u', box)}/websockify`, {
    headers: { host: new URL(previewOrigin(box, DESKTOP_PORT)).host },
  })
  await new Promise((done, fail) => browser.on('open', done).on('error', fail))
  touch.mockClear()
  const say = async (...bytes: number[]) => {
    const before = got.mock.calls.length
    browser.send(Buffer.from(bytes))
    await vi.waitFor(() => expect(got.mock.calls.length).toBe(before + 1))
  }
  later(20_000)
  await say(185) // still open
  await say(3, 1) // the picture, please
  expect(touch).not.toHaveBeenCalled()
  await say(5, 0) // the mouse
  await say(4, 1) // a key
  expect(touch).toHaveBeenCalledTimes(1)
  later(40_000)
  await say(4, 1)
  expect(touch).toHaveBeenCalledTimes(2)

  // On a stream core doesn't see, the daemon says so.
  serveSandboxActivity()
  daemon.send(JSON.stringify({ type: 'event', event: 'desktop.active', data: {} }))
  await vi.waitFor(() => expect(touch).toHaveBeenCalledTimes(3))
  // So does a command at work in a terminal nobody types in.
  daemon.send(JSON.stringify({ type: 'event', event: 'terminal.busy', data: {} }))
  await vi.waitFor(() => expect(touch).toHaveBeenCalledTimes(4))
  clock.mockRestore()
  browser.terminate()
})

const openDesktop = async (path = '/websockify') => {
  const browser = new WebSocket(`${base}${desktopLinkPrefix('u', box)}${path}`, {
    headers: { host: new URL(previewOrigin(box, DESKTOP_PORT)).host },
  })
  const messages: { data: Buffer; binary: boolean }[] = []
  browser.on('message', (data: Buffer, binary) => messages.push({ data, binary }))
  const closed = new Promise<number>((done) => browser.on('close', done))
  await new Promise((done, fail) => browser.on('open', done).on('error', fail))
  return { browser, messages, closed }
}
const dial = (token: string) =>
  new Promise<WebSocket>((done, fail) => {
    const socket = new WebSocket(base + DAEMON_SOCKET_PATH, { headers: { authorization: `Bearer ${token}` } })
    socket.on('open', () => done(socket)).on('error', fail)
  })

test('the desktop gets a connection of its own from a daemon that can', async () => {
  let link!: WebSocket
  let token = ''
  const heard: string[] = []
  linking = async (given) => {
    token = given
    link = await dial(given)
    link.on('message', (data: Buffer, binary) => heard.push(`${binary}:${data.toString()}`))
    // Said before the browser is there to hear it.
    link.send(picture)
    // It's for one connection.
    await expect(dial(given)).rejects.toThrow('401')
  }
  const { browser, messages, closed } = await openDesktop()
  link.send('héllo')
  await vi.waitFor(() =>
    expect(messages).toEqual([
      { data: picture, binary: true },
      { data: Buffer.from('héllo'), binary: false },
    ]),
  )
  browser.send(Buffer.from('key'))
  browser.send('text')
  await vi.waitFor(() => expect(heard).toEqual(['true:key', 'false:text']))
  await expect(dial(token)).rejects.toThrow('401')
  await expect(dial('nope')).rejects.toThrow('401')

  // One's end is the other's.
  link.close(4000, 'too slow')
  expect(await closed).toBe(4000)
  const second = await openDesktop()
  const ended = new Promise((done) => link.on('close', done))
  second.browser.close()
  await ended
})

test('the desktop’s way can be timed: its echo is the daemon’s own, without the desktop’s password', async () => {
  let link!: WebSocket
  linking = async (given) => void (link = await dial(given))
  const desktop = await openDesktop()
  expect(asked).toMatchObject({ port: DESKTOP_PORT, path: '/websockify' })
  expect(asked.headers.map(([name]) => name)).toContain('authorization')
  desktop.browser.terminate()

  const { browser, messages } = await openDesktop('/echo')
  expect(asked).toMatchObject({ port: DAEMON_TERMINAL_PORT, path: DAEMON_ECHO_PATH })
  expect(asked.headers.map(([name]) => name)).not.toContain('authorization')
  link.on('message', (data: Buffer, binary) => link.send(data, { binary }))
  browser.send('?')
  await vi.waitFor(() => expect(messages.map(({ data }) => data.toString())).toEqual(['?']))
  browser.terminate()
})

test('a browser too slow for the picture holds the sandbox back, and misses nothing', async () => {
  let link!: WebSocket
  linking = async (given) => void (link = await dial(given))
  const { browser, messages } = await openDesktop()
  browser.pause()
  const frame = Buffer.alloc(1024 * 1024, 7)
  for (let n = 0; n < 60; n++) link.send(frame)
  await new Promise((done) => setTimeout(done, 300))
  // Not all of it taken in by core on the browser's behalf.
  expect(link.bufferedAmount).toBeGreaterThan(20 * 1024 * 1024)
  browser.resume()
  await vi.waitFor(() => expect(messages.length).toBe(60), 5000)
  browser.terminate()
})

test('ending the sandbox ends the desktop’s connection too', async () => {
  linking = async (given) => void (await dial(given))
  const { closed } = await openDesktop()
  disconnectDaemon(box)
  expect(await closed).toBe(1011)
})
