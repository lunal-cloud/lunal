import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CloseCode, WORKER_PATH, WORKER_PROTOCOL_VERSION } from '@lunal/shared'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'

const db = vi.hoisted(() => ({
  machine: { findUnique: vi.fn(), updateMany: vi.fn() },
  sandbox: { findMany: vi.fn(), updateMany: vi.fn() },
}))
vi.mock('../src/lib/prisma.js', () => ({ prisma: db }))

const { newMachineToken } = await import('../src/lib/machine-token.js')
const gateway = await import('../src/services/machine-gateway.js')

const facts = { hostname: 'box', cpus: 8, memoryGB: 32 }
let server: Server
let url: string
let token: string
let row: { id: string; credentialId: string; tokenHash: string; lastSeenAt: Date }
const open: WebSocket[] = []

beforeAll(async () => {
  server = createServer()
  server.on('upgrade', (req, socket, head) => {
    if (!gateway.handleWorkerUpgrade(req, socket, head)) socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${WORKER_PATH}`
})
afterAll(() => void server.close())

beforeEach(() => {
  vi.clearAllMocks()
  const made = newMachineToken('m1')
  token = made.token
  row = { id: 'm1', credentialId: 'c1', tokenHash: made.hash, lastSeenAt: new Date() }
  db.machine.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => (where.id === 'm1' ? row : null))
  db.machine.updateMany.mockResolvedValue({ count: 1 })
  db.sandbox.findMany.mockResolvedValue([])
  db.sandbox.updateMany.mockResolvedValue({ count: 0 })
})
afterEach(async () => {
  for (const socket of open.splice(0)) socket.terminate()
  await vi.waitFor(() => expect(gateway.isMachineOnline('m1')).toBe(false))
})

type Message = Record<string, any>

/** A worker that says hello; `next` gives the messages it gets, in order. */
const worker = (hello: Message = {}) => {
  const socket = new WebSocket(url)
  open.push(socket)
  const inbox: Message[] = []
  const waiting: ((message: Message) => void)[] = []
  socket.on('message', (data) => {
    const message = JSON.parse(String(data)) as Message
    const take = waiting.shift()
    if (take) take(message)
    else inbox.push(message)
  })
  socket.on('open', () =>
    socket.send(
      JSON.stringify({
        type: 'hello',
        token,
        protocol: WORKER_PROTOCOL_VERSION,
        version: '0.2.0',
        machine: facts,
        containers: [],
        ...hello,
      }),
    ),
  )
  return {
    socket,
    closed: new Promise<number>((resolve) => socket.on('close', resolve)),
    next: () => new Promise<Message>((resolve) => (inbox.length ? resolve(inbox.shift()!) : waiting.push(resolve))),
    send: (message: Message) => socket.send(JSON.stringify(message)),
  }
}

test('turns away a token it doesn’t know', async () => {
  expect(await worker({ token: newMachineToken('m1').token }).closed).toBe(CloseCode.Unauthorized)
  expect(await worker({ token: 'nonsense' }).closed).toBe(CloseCode.Unauthorized)
})

test('turns away a protocol it doesn’t speak', async () => {
  expect(await worker({ protocol: 99 }).closed).toBe(CloseCode.UnsupportedProtocol)
})

test('the newest connection replaces the one before', async () => {
  const first = worker()
  await first.next()
  const second = worker()
  await second.next()
  expect(await first.closed).toBe(CloseCode.Replaced)
  expect(gateway.isMachineOnline('m1')).toBe(true)
})

test('runs a job and gives its result', async () => {
  const w = worker()
  await w.next()
  const result = gateway.callMachine('m1', 'state', { externalId: 'lunal-a' }, 1000)
  const job = await w.next()
  expect(job).toMatchObject({ type: 'job', name: 'state', params: { externalId: 'lunal-a' } })
  w.send({ type: 'response', id: job.id, ok: true, result: { state: 'STOPPED' } })
  expect(await result).toEqual({ state: 'STOPPED' })
})

test('rejects with the worker’s own error code', async () => {
  const w = worker()
  await w.next()
  const result = gateway.callMachine('m1', 'destroy', { externalId: 'lunal-a' }, 1000)
  const failed = expect(result).rejects.toMatchObject({ name: 'MachineJobError', code: 'not_found', message: 'gone' })
  const job = await w.next()
  w.send({ type: 'response', id: job.id, ok: false, error: { code: 'not_found', message: 'gone' } })
  await failed
})

test('a job that gets no answer times out', async () => {
  await worker().next()
  await expect(gateway.callMachine('m1', 'state', { externalId: 'lunal-a' }, 50)).rejects.toMatchObject({ code: 'timeout' })
})

test('a machine that isn’t connected, or drops mid-job, is offline', async () => {
  await expect(gateway.callMachine('m1', 'state', { externalId: 'lunal-a' }, 1000)).rejects.toMatchObject({ name: 'MachineOfflineError' })
  const w = worker()
  await w.next()
  const failed = expect(gateway.callMachine('m1', 'state', { externalId: 'lunal-a' }, 1000)).rejects.toMatchObject({
    name: 'MachineOfflineError',
  })
  await w.next()
  w.socket.terminate()
  await failed
})

test('says which containers to remove: only those whose sandbox isn’t live on this machine', async () => {
  db.sandbox.findMany.mockResolvedValue([{ id: 'live' }])
  const welcome = await worker({ containers: ['live', 'ended', 'unknown'] }).next()
  expect(welcome).toMatchObject({ type: 'welcome', machineId: 'm1', remove: ['ended', 'unknown'] })
  expect(db.sandbox.findMany.mock.calls[0]![0].where).toEqual({
    id: { in: ['live', 'ended', 'unknown'] },
    credentialId: 'c1',
    status: { in: ['STARTING', 'RUNNING', 'STOPPED'] },
  })
})

test('hands over a deadline set while the worker was away, once', async () => {
  gateway.rememberDeadline('m1', 'lunal-a', 600_000)
  const first = worker()
  const { deadlines } = await first.next()
  expect(deadlines['lunal-a']).toBeGreaterThan(590_000)
  expect(deadlines['lunal-a']).toBeLessThanOrEqual(600_000)
  first.socket.close()
  await first.closed
  expect((await worker().next()).deadlines).toEqual({})
})

test('back after hours away, its sandboxes’ unused time starts again', async () => {
  row.lastSeenAt = new Date(Date.now() - 2 * 60 * 60_000)
  await worker().next()
  expect(db.sandbox.updateMany).toHaveBeenCalledWith({
    where: { credentialId: 'c1', status: { in: ['STARTING', 'RUNNING', 'STOPPED'] } },
    data: { lastActiveAt: expect.any(Date) },
  })
})

test('a short drop leaves their unused time alone', async () => {
  row.lastSeenAt = new Date(Date.now() - 5 * 60_000)
  await worker().next()
  expect(db.sandbox.updateMany).not.toHaveBeenCalled()
})

test('disconnecting a machine closes it for good', async () => {
  const w = worker()
  await w.next()
  gateway.disconnectMachine('m1', 'machine removed')
  expect(await w.closed).toBe(CloseCode.Unauthorized)
})

test('answers pings, and drops malformed messages', async () => {
  const w = worker()
  await w.next()
  w.socket.send('not json')
  w.send({ type: 'response' })
  w.send({ type: 'ping', at: 5 })
  expect(await w.next()).toEqual({ type: 'pong', at: 5 })
})

test('a worker whose token is retired while it says hello is turned away, and doesn’t replace the new one', async () => {
  const current = worker()
  await current.next()
  // The database still knows the token, and it's retired before core hears that.
  db.machine.updateMany.mockImplementationOnce(async () => {
    queueMicrotask(() => gateway.disconnectMachine('m1', 'paired again'))
    return { count: 1 }
  })
  const stale = worker()
  // Closed as unknown, never welcomed: neither one replaced the other.
  expect(await Promise.race([stale.closed, stale.next()])).toBe(CloseCode.Unauthorized)
  expect(await current.closed).toBe(CloseCode.Unauthorized)
})

test('an answer that makes no sense is an error, not a result', async () => {
  const w = worker()
  await w.next()
  const failed = expect(gateway.callMachine('m1', 'state', { externalId: 'lunal-a' }, 1000)).rejects.toMatchObject({
    name: 'MachineJobError',
    code: 'unknown',
  })
  w.send({ type: 'response', id: (await w.next()).id, ok: true, result: { state: 'FINE' } })
  await failed
})
