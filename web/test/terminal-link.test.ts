import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { TerminalPlace } from '@lunal/shared'
import { piecesOf, TerminalLink, type LinkOptions, type LinkState } from '../src/lib/terminalLink.ts'

/*
 * A terminal's connection against a shell that counts as the daemon does, and
 * a core that carries it: whatever drops, and whenever, the screen ends up as
 * the shell's and each keystroke gets there once.
 */

type Message = Record<string, unknown> & { type: string }
const bytes = (text: string) => new TextEncoder().encode(text)
const textOf = (data: Uint8Array) => new TextDecoder().decode(data)

/** One end of a connection: what's sent takes a moment, in order, and nothing of it arrives once it's cut. */
class Socket {
  static OPEN = 1
  binaryType = ''
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(
    readonly url: string,
    readonly server: (socket: Socket, message: Message) => void = world.server,
    readonly delay = 20,
  ) {
    world.sockets.add(this)
    if (!world.down) setTimeout(() => this.readyState === 0 && ((this.readyState = 1), this.onopen?.()), this.delay)
    else setTimeout(() => this.cut(), 5)
  }
  send(text: string) {
    setTimeout(() => this.readyState === 1 && this.server(this, JSON.parse(text) as Message), this.delay)
  }
  say(message: Message, data?: Uint8Array) {
    setTimeout(() => {
      if (this.readyState !== 1) return
      this.onmessage?.({ data: JSON.stringify(message) })
      if (data) this.onmessage?.({ data: data.slice().buffer })
    }, this.delay)
  }
  print(data: Uint8Array) {
    setTimeout(() => this.readyState === 1 && this.onmessage?.({ data: data.slice().buffer }), this.delay)
  }
  close() {
    this.readyState = 3
    world.left(this)
  }
  cut() {
    if (this.readyState === 3) return
    this.close()
    this.onclose?.()
  }
}

/** The shell, and who it's shown to: a browser by core, and one straight. */
const makeWorld = () => {
  let stream = 'one'
  let printed = ''
  let typed = new Map<string, number>()
  let got = ''
  let viaCore: Socket | null = null
  let straight: Socket | null = null
  const state = {
    sockets: new Set<Socket>(),
    down: false,
    offers: true,
    quiet: false,
    size: { cols: 80, rows: 24 },
    asked: [] as Message[],
    get got() {
      return got
    },
    get printed() {
      return printed
    },
    print(text: string) {
      printed += text
      ;(straight ?? viaCore)?.print(bytes(text))
    },
    newShell() {
      stream += '+'
      printed = ''
      typed = new Map()
      got = ''
    },
    exit() {
      viaCore?.say({ type: 'exit', code: 0 })
      const [core, direct] = [viaCore, straight]
      state.newShell()
      setTimeout(() => (direct?.cut(), core?.cut()), 25)
    },
    left(socket: Socket) {
      if (viaCore === socket) viaCore = null
      if (straight === socket) straight = null
    },
    screen(socket: Socket, client: string, have?: TerminalPlace) {
      const resumes = have?.stream === stream && have.at > printed.length - 400
      const at = resumes ? have.at : printed.length
      socket.say(
        { type: 'screen', stream, at, reset: !resumes, ...state.size, typed: typed.get(client) ?? 0 },
        bytes(resumes ? printed.slice(at) : printed),
      )
    },
    server(socket: Socket, message: Message) {
      state.asked.push(message)
      if (state.quiet) return
      const { client, have } = (message.sync ?? {}) as { client: string; have?: TerminalPlace }
      const clientOf = (socket as unknown as { client: string }).client
      const direct = socket.url.startsWith('direct')
      if (message.type === 'auth') {
        Object.assign(socket, { client })
        if (direct) straight = socket
        else viaCore = socket
        if (message.straight && straight) return
        state.screen(socket, client, have)
        if (!direct && state.offers) socket.say({ type: 'direct', url: 'direct', ticket: 'ticket' })
      } else if (message.type === 'input') {
        const n = message.n as number
        if (n <= (typed.get(clientOf) ?? 0)) return
        typed.set(clientOf, n)
        got += message.data as string
      } else if (message.type === 'direct-off') {
        straight = null
        state.screen(socket, clientOf, message.have as TerminalPlace | undefined)
      } else if (message.type === 'direct-on') {
        if (!straight) socket.say({ type: 'direct', url: 'direct', ticket: 'ticket' })
      } else if (message.type === 'sync') state.screen(socket, clientOf, message.have as TerminalPlace | undefined)
      else if (message.type === 'ping') socket.say({ type: 'pong' })
    },
  }
  return state
}
let world: ReturnType<typeof makeWorld>

const connect = (options: Partial<LinkOptions> = {}) => {
  const seen = { screen: '', replaced: 0, late: '', states: [] as LinkState[] }
  const link = new TerminalLink({
    terminal: 'shell',
    dial: () => new Socket('core') as unknown as WebSocket,
    token: async () => 'token',
    wake: () => true,
    shown: () => true,
    onState: (state) => seen.states.push(state),
    screen: {
      size: () => world.size,
      write: (data, drawn, late) => {
        seen.screen += textOf(data)
        if (late) seen.late += textOf(data)
        drawn()
      },
      replace: (data, drawn) => {
        seen.screen = textOf(data)
        seen.replaced++
        drawn()
      },
    },
    ...options,
  })
  link.connect()
  return { link, seen }
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const cut = (which: string) => {
  for (const socket of [...world.sockets]) if (socket.readyState !== 3 && which.includes(socket.url)) socket.cut()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  world = makeWorld()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('whatever drops, the screen is the shell’s and each key gets there once', async () => {
  for (let seed = 1; seed <= 100; seed++) {
    world = makeWorld()
    world.offers = seed % 4 !== 0
    let at = seed
    const upTo = (max: number) => {
      at = (Math.imul(at ^ (at >>> 15), 2246822519) + 0x9e3779b9) | 0
      return ((at ^ (at >>> 13)) >>> 0) % max
    }
    const { link, seen } = connect()
    let keys = ''
    for (let i = 0; i < 250; i++) {
      const what = upTo(20)
      if (what < 9) world.print(`${i}${'.'.repeat(upTo(60))}\n`)
      else if (what < 16) {
        keys += `k${i};`
        link.input(`k${i};`)
      } else if (what === 16) cut(['core', 'direct', 'core direct'][upTo(3)]!)
      else if (what === 17) link.check()
      else if (what === 18) world.down = upTo(3) === 0
      await wait(upTo(60))
    }
    world.down = false
    await wait(30_000)
    expect(seen.screen, `seed ${seed}`).toBe(world.printed)
    expect(world.got, `seed ${seed}`).toBe(keys)
    expect(link.current).toBe('ready')
    link.close()
  }
}, 60_000)

test('a short drop leaves the screen alone, and is told what was printed meanwhile', async () => {
  const { seen } = connect()
  await wait(500)
  world.print('before\n')
  await wait(100)
  const { replaced } = seen
  cut('core direct')
  world.print('meanwhile\n')
  await wait(500)
  expect(seen).toMatchObject({ screen: 'before\nmeanwhile\n', replaced, late: 'meanwhile\n' })
})

test('output that comes as it moves from one path to the other isn’t late', async () => {
  const { seen } = connect()
  world.print('a')
  for (let i = 0; i < 40; i++) {
    world.print('.')
    await wait(7)
  }
  await wait(300)
  expect(seen.screen).toBe(world.printed)
  expect(seen.late).toBe('')
})

test('a shell that exits is followed by a new one, without the keys of the old', async () => {
  const { link, seen } = connect()
  await wait(500)
  world.print('bye')
  link.input('exit\r')
  await wait(100)
  world.exit()
  world.print('new $ ')
  await wait(1000)
  expect(seen.screen).toBe('new $ ')
  expect(world.got).toBe('')
  // It doesn't say it had the old one: that it's new needs no note.
  const again = world.asked.filter((message) => message.type === 'auth' && message.token).at(-1)
  expect(again!.sync).not.toHaveProperty('have')
})

test('a connection that’s gone without a word is found out by typing, and dialed again', async () => {
  const { link } = connect()
  await wait(500)
  // The laptop slept: nothing comes, and nothing says so.
  for (const socket of world.sockets) Object.defineProperty(socket, 'server', { value: () => {} })
  link.input('ls')
  await wait(9_000)
  expect(world.got).toBe('ls')
})

test('another window that takes it isn’t fought over', async () => {
  world.offers = false
  const { link, seen } = connect()
  await wait(500)
  const [socket] = world.sockets
  socket!.say({ type: 'error', code: 'taken' })
  await wait(30)
  socket!.cut()
  await wait(60_000)
  expect(world.sockets.size).toBe(1)
  expect(seen.states.at(-1)).toBe('elsewhere')
  link.takeBack()
  await wait(500)
  expect(link.current).toBe('ready')
})

test('a sleeping sandbox is left alone until someone types', async () => {
  world.offers = false
  const { link } = connect()
  await wait(500)
  const [socket] = world.sockets
  socket!.say({ type: 'error', code: 'asleep' })
  await wait(30)
  socket!.cut()
  await wait(60_000)
  expect(world.sockets.size).toBe(1)
  link.input('ls\r')
  await wait(500)
  expect(world.got).toBe('ls\r')
})

test('a core that doesn’t number its output is drawn as it comes', async () => {
  const { link, seen } = connect({
    dial: () =>
      new Socket('old', (socket, message) => {
        if (message.type === 'auth') {
          socket.print(bytes('hello $ '))
          socket.say({ type: 'ready' })
        } else if (message.type === 'input') socket.print(bytes(message.data as string))
      }) as unknown as WebSocket,
  })
  await wait(200)
  link.input('ls')
  await wait(200)
  expect(seen.screen).toBe('hello $ ls')
  expect(link.current).toBe('ready')
})

test('a long paste goes in pieces, with no character cut in two', () => {
  const paste = `${'a'.repeat(16 * 1024 - 1)}🔥${'b'.repeat(40_000)}`
  const pieces = piecesOf(paste)
  expect(pieces.join('')).toBe(paste)
  for (const piece of pieces) {
    expect(piece.length).toBeLessThanOrEqual(16 * 1024)
    expect(piece.isWellFormed()).toBe(true)
  }
})
