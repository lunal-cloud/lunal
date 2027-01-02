import { once } from 'node:events'
import { createServer, get, type IncomingMessage } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { devtoolsToken } from '../src/lib/crypto.ts'
import { previewOrigin } from '../src/lib/preview-url.ts'
import { handlePreviewRequest, handlePreviewUpgrade } from '../src/services/preview-gateway.ts'

/* Previews from a sandbox that answers with whatever it likes: core refuses what it can't pass on, and stays up. */

const MB = 1024 * 1024
const sandbox = 'abcdefgh12'
type Listener = (event: string, data: unknown) => void
const daemon = vi.hoisted(() => ({
  call: vi.fn<(method: string, params: { id: string }) => Promise<unknown>>(),
  notify: vi.fn<(method: string, params: object) => void>(),
  listeners: new Set<Listener>(),
}))
const emit = (event: string, data: unknown) => {
  for (const listener of daemon.listeners) listener(event, data)
}
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUnique: async () => ({ userId: 'user', status: 'RUNNING' }) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: vi.fn() }))
vi.mock('../src/services/sandbox-service.ts', () => ({ sandboxToucher: async () => () => {}, withSandboxAwake: vi.fn() }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  daemonStatus: () => ({ connected: true }),
  followDaemon: (_id: string, { onEvent }: { onEvent: Listener }) => {
    daemon.listeners.add(onEvent)
    return () => daemon.listeners.delete(onEvent)
  },
  callDaemon: (_id: string, method: string, params: { id: string }) => daemon.call(method, params),
  notifyDaemon: (_id: string, method: string, params: object) => daemon.notify(method, params),
  sendDaemonWsMessage: vi.fn(),
}))

const host = new URL(previewOrigin(sandbox, 3000)).host
const server = createServer((req, res) => void (handlePreviewRequest(req, res) || res.writeHead(404).end()))
server.on('upgrade', (req, socket, head) => void handlePreviewUpgrade(req, socket, head))
let port = 0
const unhandled = vi.fn()
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  port = (server.address() as AddressInfo).port
  // In production, either of these ends core.
  process.on('unhandledRejection', unhandled)
  process.on('uncaughtException', unhandled)
})
afterAll(() => {
  process.off('unhandledRejection', unhandled)
  process.off('uncaughtException', unhandled)
  server.closeAllConnections()
  server.close()
})
beforeEach(() => vi.clearAllMocks())
afterEach(async () => {
  await new Promise((done) => setTimeout(done, 10))
  expect(unhandled).not.toHaveBeenCalled()
})

const tick = () => new Promise((done) => setTimeout(done))

/** Asks the preview for a page, and gives back its response as it begins. */
const ask = (path = '/', headers: Record<string, string> = {}) =>
  new Promise<IncomingMessage>((done, fail) => get({ port, path, headers: { host, ...headers }, agent: false }, done).on('error', fail))
const bodyOf = async (response: IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
/** Has the sandbox answer with `head`, then `then`. */
const answer = (head: unknown, then: (id: string) => unknown = (id) => emit('http.end', { id })) =>
  daemon.call.mockImplementationOnce(async (_method, { id }) => {
    setTimeout(() => void then(id))
    return head
  })
const html = { accept: 'text/html' }

test.each([
  null,
  'HTTP/1.1 200 OK',
  {},
  { status: 200 },
  { status: 99, statusText: 'Odd', headers: [] },
  { status: 101, statusText: '', headers: [] },
  { status: 1000, statusText: '', headers: [] },
  { status: '200', statusText: '', headers: [] },
])('%j isn’t a response: a 502, and the sandbox is told to stop', async (head) => {
  answer(head)
  const response = await ask()
  expect(response.statusCode).toBe(502)
  expect(String(await bodyOf(response))).toContain('Preview unavailable')
  expect(daemon.notify).toHaveBeenCalledWith('http.cancel', { id: expect.any(String) })
})

test.each([{}, html])('a reason and headers Node wouldn’t send don’t cost the page (%j)', async (headers) => {
  answer({
    status: 200,
    statusText: 'わかった',
    headers: [
      ['content-type', 'text/html'],
      ['content-disposition', 'inline; filename="日本.html"'],
      ['bad name', 'x'],
      ['x-split', 'a\r\nset-cookie: b=c'],
      ['constructor', 'mine'],
      ['__proto__', 'mine too'],
      ['x-number', 7],
      'nothing',
    ],
  })
  const response = await ask('/', headers)
  expect(response.statusCode).toBe(200)
  expect(Buffer.from(response.headers['content-disposition']!, 'latin1').toString()).toBe('inline; filename="日本.html"')
  expect(response.headers['x-split']).toBeUndefined()
  expect(response.headers['set-cookie']).toBeUndefined()
  expect(response.headers['x-number']).toBeUndefined()
  expect(response.rawHeaders[response.rawHeaders.indexOf('constructor') + 1]).toBe('mine')
  await bodyOf(response)
})

test('a body without a head isn’t kept', async () => {
  daemon.call.mockImplementationOnce((_method, { id }) => {
    setTimeout(() => emit('http.data', { id, data: Buffer.alloc(2 * MB) }))
    return new Promise(() => {})
  })
  expect((await ask()).statusCode).toBe(502)
})

test('a page too large for our scripts goes out as it comes, whole', async () => {
  const piece = Buffer.alloc(MB, 'a')
  let id = ''
  answer({ status: 200, statusText: 'Fine', headers: [['content-type', 'text/html']] }, (given) => {
    id = given
    for (let n = 0; n < 6; n++) emit('http.data', { id, data: piece })
  })
  // It begins while the page is still being sent.
  const response = await ask('/', html)
  expect(response.statusMessage).toBe('Fine')
  emit('http.data', { id, data: piece })
  emit('http.end', { id })
  const body = await bodyOf(response)
  expect(body.length).toBe(7 * MB)
  expect(body.every((byte) => byte === 97)).toBe(true)
})

test('nothing is asked of the sandbox for a browser that left while it was being reached', async () => {
  const reached = Promise.withResolvers<null>()
  const { prisma } = await import('../src/lib/prisma.ts')
  const find = vi
    .spyOn(prisma.sandbox, 'findUnique')
    .mockReturnValueOnce(reached.promise.then(() => ({ userId: 'user', status: 'RUNNING' })) as never)
  const other = new URL(previewOrigin('leftalready1', 3000)).host
  const request = get({ port, path: '/', headers: { host: other }, agent: false }).on('error', () => {})
  await vi.waitFor(() => expect(find).toHaveBeenCalled())
  request.destroy()
  await new Promise((done) => setTimeout(done, 50))
  reached.resolve(null)
  await new Promise((done) => setTimeout(done, 20))
  expect(daemon.call).not.toHaveBeenCalled()
})

const holds = () =>
  daemon.notify.mock.calls.filter(([method]) => method === 'stream.hold').map(([, params]) => (params as { on: boolean }).on)
const proxied = `/__lunal/devtools/${devtoolsToken(sandbox)}/proxy?url=${encodeURIComponent(`http://${host}/app.js`)}`

test.each(['/', proxied])('a slow browser holds the sandbox back, and gets everything (%s)', async (path) => {
  const piece = Buffer.alloc(MB, 7)
  let id = ''
  answer({ status: 200, statusText: '', headers: [['content-type', 'text/javascript']] }, (given) => {
    id = given
    for (let n = 0; n < 20; n++) emit('http.data', { id, data: piece })
  })
  const response = await ask(path)
  response.pause()
  await vi.waitFor(() => expect(holds()).toEqual([true]))
  response.resume()
  let size = 0
  response.on('data', (chunk: Buffer) => (size += chunk.length))
  await vi.waitFor(() => expect(holds()).toEqual([true, false]))
  emit('http.end', { id })
  await once(response, 'end')
  expect(size).toBe(20 * MB)
  expect(response.headers['content-type']).toBe('text/javascript')
})

test.each(['/', proxied])('one that doesn’t hold back is cut off (%s)', async (path) => {
  const piece = Buffer.alloc(MB)
  let sent = 0
  answer({ status: 200, statusText: '', headers: [] }, async (id) => {
    while (sent < 500 && daemon.listeners.size) {
      emit('http.data', { id, data: piece })
      if (sent++ % 10 === 0) await tick()
    }
  })
  const response = await ask(path)
  response.on('error', () => {})
  response.pause()
  await vi.waitFor(() => expect(daemon.notify).toHaveBeenCalledWith('http.cancel', expect.anything()))
  expect(sent).toBeLessThan(100)
  response.resume()
  await new Promise((done) => response.on('close', done))
  expect(response.complete).toBe(false)
})

test('what has ended but still waits for its browser counts too', async () => {
  const fill = async (id: string) => {
    for (let n = 0; n < 30; n++) {
      emit('http.data', { id, data: Buffer.alloc(MB) })
      if (n % 10 === 0) await tick()
    }
    emit('http.end', { id })
  }
  const waiting: IncomingMessage[] = []
  for (let n = 0; n < 3; n++) {
    answer({ status: 200, statusText: '', headers: [] }, fill)
    const response = await ask()
    response.on('error', () => {})
    response.pause()
    waiting.push(response)
  }
  await vi.waitFor(() => expect(daemon.notify).toHaveBeenCalledWith('http.cancel', expect.anything()))
  for (const response of waiting) response.destroy()
  // Once they've gone, there's room again.
  await new Promise((done) => setTimeout(done, 50))
  daemon.notify.mockClear()
  answer({ status: 200, statusText: '', headers: [] }, fill)
  expect((await bodyOf(await ask())).length).toBe(30 * MB)
  expect(daemon.notify).not.toHaveBeenCalledWith('http.cancel', expect.anything())
})

/** Opens a WebSocket to the preview by hand, so it can stop reading. */
const upgrade = async () => {
  const socket = connect(port, '127.0.0.1')
  socket.on('error', () => {})
  socket.write(
    `GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`,
  )
  return socket
}

test('a socket the sandbox opens with nonsense is an ordinary socket', async () => {
  daemon.call.mockResolvedValueOnce(null)
  const socket = await upgrade()
  const [data] = (await once(socket, 'data')) as [Buffer]
  expect(data.toString()).toMatch(/^HTTP\/1\.1 101 /)
  expect(data.toString()).not.toContain('Sec-WebSocket-Protocol')
  socket.destroy()
})

test('a socket whose browser stops reading holds the sandbox back, then is cut off', async () => {
  const opened = Promise.withResolvers<string>()
  daemon.call.mockImplementationOnce(async (_method, { id }) => {
    opened.resolve(id)
    return { protocol: '' }
  })
  const socket = await upgrade()
  await once(socket, 'data')
  socket.pause()
  const id = await opened.promise
  let sent = 0
  for (; sent < 500 && daemon.listeners.size; sent++) {
    emit('ws.message', { id, data: Buffer.alloc(MB), binary: true })
    if (sent % 10 === 0) await tick()
  }
  expect(holds()[0]).toBe(true)
  expect(sent).toBeLessThan(100)
  expect(daemon.notify).toHaveBeenCalledWith('ws.close', expect.objectContaining({ id }))
  socket.destroy()
})
