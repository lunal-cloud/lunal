import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'

/*
 * A browser's terminal connection, with a daemon made up here: what each kind
 * of browser is sent, by each kind of daemon.
 */

type Listeners = { onEvent(event: string, data: unknown): void; onDisconnect(): void }
const daemon = vi.hoisted(() => ({
  connected: true,
  terminalSync: true,
  shells: new Set<string>(),
  calls: [] as { method: string; params: Record<string, unknown> }[],
  listeners: new Set<{ onEvent(event: string, data: unknown): void; onDisconnect(): void }>(),
  status: 'RUNNING',
  woken: 0,
}))
const emit = (event: string, data: unknown) => {
  for (const listener of [...daemon.listeners]) (listener as Listeners).onEvent(event, data)
}
const calls = (method: string) => daemon.calls.filter((call) => call.method === method).map((call) => call.params)

vi.mock('../src/services/daemon-gateway.ts', async () => {
  const { HttpError } = await import('../src/lib/http-error.ts')
  return {
    daemonStatus: () =>
      daemon.connected ? { connected: true, terminalPort: null, terminalSync: daemon.terminalSync } : { connected: false },
    daemonTokenVersion: () => 1,
    waitForDaemon: async () => daemon.connected,
    followDaemon: (_id: string, listener: Listeners) => {
      daemon.listeners.add(listener)
      return () => daemon.listeners.delete(listener)
    },
    notifyDaemon: (_id: string, method: string, params: Record<string, unknown>) => void daemon.calls.push({ method, params }),
    callDaemon: async (_id: string, method: string, params: Record<string, unknown>) => {
      daemon.calls.push({ method, params })
      const id = params.id as string
      if (method === 'terminal.list') return [...daemon.shells].map((shell) => ({ id: shell, kind: null }))
      if (method === 'terminal.close') return void daemon.shells.delete(id)
      if (method === 'terminal.attach' && !daemon.shells.has(id)) throw new HttpError(502, 'daemon_not_found', 'No such terminal.')
      daemon.shells.add(id)
      const sync = params.sync as { tag: string; have?: { stream: string; at: number } } | undefined
      if (!daemon.terminalSync || !sync) return { pid: 1, data: Buffer.from('kept $ ').toString('base64') }
      const { have } = sync
      const state = { stream: 'shell', at: have?.at ?? 100, reset: !have, cols: params.cols, rows: params.rows, typed: 3 }
      emit('terminal.screen', { id, tag: sync.tag, ...state, data: Buffer.from(have ? 'missed' : 'screen').toString('base64') })
      return { pid: null, data: '' }
    },
  }
})
vi.mock('../src/lib/prisma.ts', () => {
  const sandbox = () => ({ id: 'box', status: daemon.status, repoPath: '/work' })
  return {
    prisma: {
      task: {
        findFirst: async () => ({ id: 'task', sandboxId: 'box', sandbox: sandbox() }),
        findUnique: async () => ({ sandboxId: 'box' }),
      },
      sandbox: { findUnique: async () => sandbox() },
    },
  }
})
vi.mock('../src/services/cli-session-service.ts', () => ({
  isCliToken: () => true,
  cliSession: async (token: string) => ({ user: token === 'good' ? { id: 'user', blocked: false, emailVerified: true } : null }),
}))
vi.mock('../src/services/user-service.ts', () => ({ getOrProvisionUser: vi.fn() }))
vi.mock('../src/services/git-login.ts', () => ({ freshenGitLogin: async () => {} }))
vi.mock('../src/services/sandbox-vars.ts', () => ({ liveSharedVars: async () => ({}) }))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: async () => ({ id: 'box' }) }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: async () => void (daemon.connected = true) }))
vi.mock('../src/services/sandbox-service.ts', () => ({
  daemonSocketUrl: (url: string) => url,
  getSandboxBrowserUrl: async () => null,
  sandboxToucher: async () => () => {},
  withSandboxAwake: async (_user: string, _id: string, _ms: number, fn: () => Promise<unknown>) => (daemon.woken++, fn()),
}))
vi.mock('../src/lib/origins.ts', () => ({
  authorizedPartiesFor: () => [],
  isAllowedOrigin: () => true,
  isNativeAzp: () => false,
  isNativeSocket: () => false,
}))

const { createTerminalServer, endUserTerminals } = await import('../src/services/terminal-service.ts')
let server: Server
beforeAll(async () => {
  const terminals = createTerminalServer()
  server = createServer()
  server.on('upgrade', (req, socket, head) => terminals.handleUpgrade(req, socket, head) || socket.destroy())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})
afterAll(() => server.close())
beforeEach(() => {
  Object.assign(daemon, { connected: true, terminalSync: true, calls: [], status: 'RUNNING', woken: 0 })
  daemon.shells.clear()
})

/** A browser's end: what it's told, output as text. */
const browser = async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/tasks/task/terminal`)
  const heard: unknown[] = []
  socket.on('message', (data, binary) => heard.push(binary ? data.toString() : JSON.parse(data.toString())))
  await new Promise((resolve) => socket.once('open', resolve))
  const until = (count: number) => vi.waitFor(() => expect(heard.length).toBeGreaterThanOrEqual(count), { interval: 5 })
  return { socket, heard, until, say: (message: object) => socket.send(JSON.stringify(message)) }
}
const auth = (terminal: string, more: object = {}) => ({ type: 'auth', token: 'good', terminal, cols: 80, rows: 24, wake: true, ...more })
const print = (id: string, text: string) => emit('terminal.data', { id, data: new Uint8Array(Buffer.from(text)) })

test('a browser that tells places apart gets the screen, then the output after it', async () => {
  const id = crypto.randomUUID()
  const { heard, until, say, socket } = await browser()
  say(auth(id, { sync: { client: 'me' } }))
  await until(2)
  print(id, 'more')
  await until(3)
  expect(heard).toEqual([{ type: 'screen', stream: 'shell', at: 100, reset: true, cols: 80, rows: 24, typed: 3 }, 'screen', 'more'])
  // Opened at once, without asking first whether it's there.
  expect(daemon.calls.map(({ method }) => method)).toEqual(['terminal.open'])
  say({ type: 'input', data: 'ls', n: 4 })
  await vi.waitFor(() => expect(calls('terminal.input')).toEqual([{ id, data: 'ls', client: 'me', n: 4 }]))
  socket.close()
  // Nobody is looking: its output stays in the sandbox.
  await vi.waitFor(() => expect(calls('terminal.unwatch')).toEqual([{ id }]))
})

test('coming back, it gets only what it missed', async () => {
  const id = crypto.randomUUID()
  const first = await browser()
  first.say(auth(id, { sync: { client: 'me' } }))
  await first.until(2)
  first.socket.terminate()
  const { heard, until, say } = await browser()
  say(auth(id, { sync: { client: 'me', have: { stream: 'shell', at: 60 } } }))
  await until(2)
  expect(heard).toEqual([{ type: 'screen', stream: 'shell', at: 60, reset: false, cols: 80, rows: 24, typed: 3 }, 'missed'])
})

test('when the sandbox’s link drops and comes back, it goes on from where it was', async () => {
  const id = crypto.randomUUID()
  const { heard, until, say } = await browser()
  say(auth(id, { sync: { client: 'me' } }))
  await until(2)
  print(id, '12345')
  await until(3)
  for (const listener of [...daemon.listeners]) (daemon.listeners.delete(listener), (listener as Listeners).onDisconnect())
  await until(6)
  expect(heard.slice(3)).toEqual([{ type: 'reconnecting' }, expect.objectContaining({ type: 'screen', at: 105, reset: false }), 'missed'])
})

test('one from before that gets a reset, the screen and a ready', async () => {
  const id = crypto.randomUUID()
  const { heard, until, say } = await browser()
  say(auth(id))
  await until(3)
  print(id, 'more')
  await until(4)
  expect(heard).toEqual([{ type: 'reset' }, 'screen', { type: 'ready' }, 'more'])
})

test('a daemon that doesn’t keep screens has its output kept here', async () => {
  daemon.terminalSync = false
  const id = crypto.randomUUID()
  daemon.shells.add(id)
  const first = await browser()
  first.say(auth(id, { sync: { client: 'me' } }))
  await first.until(2)
  print(id, 'more')
  await first.until(3)
  expect(first.heard.slice(1)).toEqual(['kept $ ', 'more'])
  const again = await browser()
  again.say(auth(id, { sync: { client: 'me', have: { stream: 'shell', at: 5 } } }))
  await again.until(2)
  expect(again.heard).toEqual([expect.objectContaining({ type: 'screen', reset: true, at: 11 }), 'kept $ more'])
  // The newest has it.
  await first.until(4)
  expect(first.heard.at(-1)).toMatchObject({ type: 'error', code: 'taken' })
})

test('one that only connects ahead doesn’t take it from a window that has it', async () => {
  const id = crypto.randomUUID()
  const first = await browser()
  first.say(auth(id, { sync: { client: 'one' } }))
  await first.until(2)
  const ahead = await browser()
  ahead.say(auth(id, { ifFree: true, sync: { client: 'two' } }))
  await ahead.until(1)
  expect(ahead.heard).toEqual([expect.objectContaining({ type: 'error', code: 'taken' })])
  print(id, 'more')
  await first.until(3)
  expect(first.heard.at(-1)).toBe('more')
})

test('a page nobody is at doesn’t wake a sleeping sandbox; someone coming back does', async () => {
  Object.assign(daemon, { connected: false, status: 'STOPPED' })
  const id = crypto.randomUUID()
  const left = await browser()
  left.say(auth(id, { wake: false, sync: { client: 'me' } }))
  await left.until(1)
  expect(left.heard).toEqual([expect.objectContaining({ type: 'error', code: 'asleep' })])
  expect(daemon.woken).toBe(0)
  const back = await browser()
  back.say(auth(id, { sync: { client: 'me' } }))
  await back.until(2)
  expect(daemon.woken).toBe(1)
})

test('signed in ahead, its token isn’t needed again', async () => {
  const { heard, until, say } = await browser()
  say({ type: 'hello', token: 'good' })
  say({ ...auth(crypto.randomUUID(), { sync: { client: 'me' } }), token: '' })
  await until(2)
  expect(heard[1]).toBe('screen')
  const stranger = await browser()
  stranger.say({ type: 'hello', token: 'bad' })
  stranger.say({ ...auth(crypto.randomUUID()), token: '' })
  await stranger.until(1)
  expect(stranger.heard).toEqual([{ type: 'error', message: 'Sign in again to use the terminal.' }])
})

test('closed before it was even found, its shell still ends', async () => {
  const id = crypto.randomUUID()
  daemon.shells.add(id)
  const { say } = await browser()
  say(auth(id, { sync: { client: 'me' } }))
  say({ type: 'close' })
  await vi.waitFor(() => expect(daemon.shells.has(id)).toBe(false))
})

test('all of someone’s shells can be ended, and whoever is at one is told why', async () => {
  const id = crypto.randomUUID()
  const { socket, heard, until, say } = await browser()
  say(auth(id, { sync: { client: 'me' } }))
  await until(2)
  const closed = new Promise((resolve) => socket.on('close', resolve))
  endUserTerminals('someone else', 'No.')
  print(id, 'still here')
  await until(3)
  endUserTerminals('user', 'This account has been blocked.')
  await closed
  expect(heard.at(-1)).toMatchObject({ type: 'error', message: 'This account has been blocked.' })
  expect(calls('terminal.close')).toContainEqual({ id })
})
