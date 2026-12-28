import { CloseCode, FINAL_CLOSE_CODES, HEARTBEAT_MS, HELLO_TIMEOUT_MS, WORKER_PATH, WORKER_PROTOCOL_VERSION } from '@lunal/shared'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import * as connection from '../src/worker/connection.js'
import { JobError } from '../src/worker/jobs.js'

type Message = Record<string, any>
const welcome = { type: 'welcome', machineId: 'm1', image: 'img:latest', heartbeatMs: 15_000, remove: [], deadlines: {} }

let core: WebSocketServer
let sockets: WebSocket[]
let inbox: Message[]
let onHello: (socket: WebSocket) => void
let link: connection.Connection
let logs: string[]
// New for each test: the last one's link may still be closing.
const newRunner = () => ({
  run: vi.fn(async (): Promise<unknown> => ({ state: 'RUNNING' })),
  connected: vi.fn(async () => {}),
  disconnected: vi.fn(),
})
let runner: ReturnType<typeof newRunner>
const listContainers = vi.fn(async () => ['a', 'b'])

beforeEach(async () => {
  runner = newRunner()
  sockets = []
  inbox = []
  logs = []
  onHello = (socket) => socket.send(JSON.stringify(welcome))
  core = new WebSocketServer({ port: 0, host: '127.0.0.1', path: WORKER_PATH })
  core.on('connection', (socket) => {
    sockets.push(socket)
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as Message
      inbox.push(message)
      if (message.type === 'hello') onHello(socket)
    })
  })
  await new Promise((resolve) => core.once('listening', resolve))
  link = new connection.Connection({
    url: `http://127.0.0.1:${(core.address() as AddressInfo).port}`,
    token: 'm1.secret',
    facts: { hostname: 'box', cpus: 8, memoryGB: 32 },
    runner,
    listContainers,
    log: (message) => logs.push(message),
  })
})
afterEach(() => {
  link.stop()
  for (const socket of core.clients) socket.terminate()
  core.close()
})

const hellos = () => inbox.filter((message) => message.type === 'hello')

test('keeps the same constants as core', () => {
  expect({
    path: connection.WORKER_PATH,
    protocol: connection.WORKER_PROTOCOL_VERSION,
    heartbeat: connection.HEARTBEAT_MS,
    hello: connection.HELLO_TIMEOUT_MS,
    final: Object.keys(connection.FINAL_CLOSES).map(Number),
  }).toEqual({
    path: WORKER_PATH,
    protocol: WORKER_PROTOCOL_VERSION,
    heartbeat: HEARTBEAT_MS,
    hello: HELLO_TIMEOUT_MS,
    final: [...FINAL_CLOSE_CODES],
  })
})

test('says hello with its token, the machine and its containers, then takes the welcome', async () => {
  void link.run()
  await vi.waitFor(() => expect(runner.connected).toHaveBeenCalledWith('img:latest', [], {}))
  expect(hellos()).toEqual([
    {
      type: 'hello',
      token: 'm1.secret',
      protocol: WORKER_PROTOCOL_VERSION,
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      machine: { hostname: 'box', cpus: 8, memoryGB: 32 },
      containers: ['a', 'b'],
    },
  ])
  expect(link.connected).toBe(true)
})

test('removes only containers it named in its hello', async () => {
  onHello = (socket) => socket.send(JSON.stringify({ ...welcome, remove: ['a', 'other'] }))
  void link.run()
  await vi.waitFor(() => expect(runner.connected).toHaveBeenCalledWith('img:latest', ['a'], {}))
})

test('won’t take an image name that Docker would read as an option', async () => {
  onHello = (socket) => socket.send(JSON.stringify({ ...welcome, image: '--all-tags' }))
  void link.run()
  await vi.waitFor(() => expect(logs.join()).toMatch(/didn’t understand/))
  expect(runner.connected).not.toHaveBeenCalled()
})

test('answers a job with its result, or its error', async () => {
  void link.run()
  await vi.waitFor(() => expect(link.connected).toBe(true))
  sockets[0]!.send(JSON.stringify({ type: 'job', id: '1', name: 'state', params: { externalId: 'lunal-a' } }))
  await vi.waitFor(() => expect(inbox).toContainEqual({ type: 'response', id: '1', ok: true, result: { state: 'RUNNING' } }))
  expect(runner.run).toHaveBeenCalledWith('state', { externalId: 'lunal-a' })

  runner.run.mockRejectedValueOnce(new JobError('not_found', 'gone'))
  sockets[0]!.send(JSON.stringify({ type: 'job', id: '2', name: 'state', params: {} }))
  await vi.waitFor(() =>
    expect(inbox).toContainEqual({ type: 'response', id: '2', ok: false, error: { code: 'not_found', message: 'gone' } }),
  )

  runner.run.mockRejectedValueOnce(new Error('odd'))
  sockets[0]!.send(JSON.stringify({ type: 'job', id: '3', name: 'state', params: {} }))
  await vi.waitFor(() => expect(inbox).toContainEqual({ type: 'response', id: '3', ok: false, error: { code: 'unknown', message: 'odd' } }))
})

test('comes back after core restarts', async () => {
  void link.run()
  await vi.waitFor(() => expect(link.connected).toBe(true))
  sockets[0]!.close(1001, 'core restarting')
  await vi.waitFor(() => expect(hellos()).toHaveLength(2), 3000)
  expect(runner.disconnected).toHaveBeenCalledTimes(1)
})

test.each([
  [CloseCode.Unauthorized, /pair it again/i],
  [CloseCode.UnsupportedProtocol, /lunal-cli@latest/],
  [CloseCode.Replaced, /another worker/i],
])('stops for good on %i, and says why', async (code, message) => {
  onHello = (socket) => socket.close(code, 'no')
  expect(await link.run()).toBe(code)
  expect(logs.join('\n')).toMatch(message)
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(hellos()).toHaveLength(1)
})

test('drops a core that went silent, and reconnects', async () => {
  onHello = (socket) => socket.send(JSON.stringify({ ...welcome, heartbeatMs: 40 }))
  void link.run()
  await vi.waitFor(() => expect(inbox.filter((message) => message.type === 'ping').length).toBeGreaterThan(1))
  await vi.waitFor(() => expect(hellos().length).toBeGreaterThan(1), 3000)
})

test('waits for Docker before it says hello: core would take no containers for none left', async () => {
  listContainers.mockRejectedValueOnce(new JobError('unavailable', 'Docker is down'))
  void link.run()
  await vi.waitFor(() => expect(logs.join()).toMatch(/Docker is down/))
  expect(hellos()).toHaveLength(0)
  await vi.waitFor(() => expect(hellos()).toHaveLength(1), 3000)
})

test('stop ends it with no close code', async () => {
  const ended = link.run()
  await vi.waitFor(() => expect(link.connected).toBe(true))
  link.stop()
  expect(await ended).toBeNull()
})
