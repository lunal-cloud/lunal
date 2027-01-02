import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MethodError } from '../src/rpc.ts'
import { encodeFrame, frameReader, HostedShells, serveShells, type ShellHost } from '../src/shell-host.ts'
import type { OpenShell, ShellEvents } from '../src/shells.ts'

/* The shells' process and the daemon's side of it, over a real socket, with shells made up here. */

const bytes = (text: string) => new Uint8Array(Buffer.from(text))
const textOf = (data: Uint8Array) => Buffer.from(data).toString()

/** Shells that only say what they're told. */
const makeFake = (events: ShellEvents) => {
  const open = new Map<string, string>()
  const host: ShellHost & { print(id: string, text: string): void; end(id: string): void; opened: OpenShell[]; typed: unknown[] } = {
    opened: [],
    typed: [],
    open: async (params) => {
      if (open.has(params.id)) throw new MethodError('exists', 'There already.')
      host.opened.push(params)
      open.set(params.id, params.history ? textOf(params.history) : '')
      return { pid: 1 }
    },
    close: (id) => void open.delete(id),
    closeAll: () => open.clear(),
    input: (...args) => void host.typed.push(args),
    resize: () => {},
    sync: (id, tag) => {
      const shown = open.get(id)
      const state = { stream: id, at: shown?.length ?? 0, reset: true, cols: 80, rows: 24, typed: 0 }
      events.screen(id, tag, shown === undefined ? null : { ...state, data: bytes(shown) })
    },
    list: async () => [...open.keys()].map((id) => ({ id, kind: null, cwd: null, command: null })),
    text: async (id) => open.get(id) ?? null,
    typeAndWait: async (id) => open.has(id),
    print: (id, text) => {
      const at = open.get(id)!.length
      open.set(id, open.get(id)! + text)
      events.output(id, bytes(text), at)
    },
    end: (id) => {
      open.delete(id)
      events.exit(id, 0)
    },
  }
  return host
}

let folder: string
let path: string
let stop: () => void = () => {}
let fake: ReturnType<typeof makeFake>
let started = 0
const serve = () => {
  started++
  stop = serveShells(
    path,
    (events) => (fake = makeFake(events)),
    () => stop(),
  )
}
/** A daemon, and all it's told, in order. */
const daemon = () => {
  const heard: string[] = []
  const shells = new HostedShells(
    path,
    {
      output: (id, data, at) => void heard.push(`${id} ${at} ${textOf(data)}`),
      screen: (id, tag, state) => void heard.push(`${id} ${tag} ${state ? `= ${textOf(state.data)}` : 'none'}`),
      exit: (id, code) => void heard.push(`${id} ended ${code}`),
      busy: () => void heard.push('busy'),
    },
    serve,
  )
  return { heard, shells }
}
const shell = (id: string, more: Partial<OpenShell> = {}): OpenShell => ({
  id,
  cols: 80,
  rows: 24,
  kind: null,
  enter: true,
  once: false,
  ...more,
})

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'shells-'))
  path = join(folder, 's')
  started = 0
})
afterEach(() => {
  stop()
  rmSync(folder, { recursive: true, force: true })
})

test('messages come back together however they’re cut', () => {
  const frames = Buffer.concat([
    encodeFrame({ type: 'output', id: 'é', at: 7 }, bytes('one')),
    encodeFrame({ type: 'exit', id: 'b', code: null }),
    encodeFrame({ type: 'output', id: 'c', at: 0 }, new Uint8Array(3000).fill(65)),
  ])
  for (const size of [1, 3, 7, 11, 64, frames.length]) {
    const got: unknown[] = []
    const read = frameReader((head, body) => got.push([head, body.length]))
    for (let i = 0; i < frames.length; i += size) read(frames.subarray(i, i + size))
    expect(got, `in pieces of ${size}`).toEqual([
      [{ type: 'output', id: 'é', at: 7 }, 3],
      [{ type: 'exit', id: 'b', code: null }, 0],
      [{ type: 'output', id: 'c', at: 0 }, 3000],
    ])
  }
  expect(() => frameReader(() => {})(Buffer.from('GET / HTTP/1.1\r\n'))).toThrow()
})

test('the first shell starts the process, and a screen keeps its place among the output', async () => {
  const { heard, shells } = daemon()
  // Nothing there: nothing started for asking.
  expect(await shells.list()).toEqual([])
  shells.sync('a', 't0', {})
  expect(heard).toEqual(['a t0 none'])
  expect(started).toBe(0)

  await shells.open(shell('a', { history: bytes('old ') }))
  expect(started).toBe(1)
  expect(textOf(fake.opened[0]!.history!)).toBe('old ')
  fake.print('a', 'one ')
  shells.sync('a', 't1', {})
  await vi.waitFor(() => expect(heard).toHaveLength(3))
  fake.print('a', 'two')
  await vi.waitFor(() => expect(heard).toHaveLength(4))
  expect(heard.slice(1)).toEqual(['a 4 one ', 'a t1 = old one ', 'a 8 two'])
  await expect(shells.open(shell('a'))).rejects.toMatchObject({ code: 'exists' })
})

test('what’s typed before it’s there arrives in order', async () => {
  const { shells } = daemon()
  const opening = shells.open(shell('a'))
  for (const key of 'abc') shells.input('a', key, { client: 'me', n: 1 })
  await opening
  await vi.waitFor(() => expect(fake.typed.map((args) => (args as string[])[1]).join('')).toBe('abc'))
})

test('a new daemon finds the shells of the one before, and each hears its own answers', async () => {
  const before = daemon()
  await before.shells.open(shell('a', { history: bytes('dev server') }))
  const after = daemon()
  expect(await after.shells.adopt()).toEqual(['a'])
  expect(started).toBe(1)
  before.shells.sync('a', 'same', {})
  after.shells.sync('a', 'same', {})
  await vi.waitFor(() => expect([before.heard, after.heard]).toEqual([['a same = dev server'], ['a same = dev server']]))
})

test('when the process dies, so are its shells said to have, and the next starts another', async () => {
  const { heard, shells } = daemon()
  await shells.open(shell('a'))
  stop()
  await vi.waitFor(() => expect(heard).toEqual(['a ended null']))
  await shells.open(shell('b'))
  expect(started).toBe(2)
  expect((await shells.list()).map(({ id }) => id)).toEqual(['b'])
})

test('a start script’s shell closed on purpose stays closed', async () => {
  const { shells } = daemon()
  await shells.open(shell('start', { once: true }))
  shells.close('start')
  stop()
  expect(await shells.open(shell('start', { once: true }))).toMatchObject({ skipped: true })
})

test('a socket left behind is no process: looking finds none, and opening meanwhile starts one', async () => {
  writeFileSync(path, '')
  const { shells } = daemon()
  const [found] = await Promise.all([shells.adopt(), shells.open(shell('a'))])
  expect(started).toBe(1)
  expect(found.filter((id) => id !== 'a')).toEqual([])
  expect((await shells.list()).map(({ id }) => id)).toEqual(['a'])
})
