import { decodeDaemonFrame, MAX_MESSAGE_BYTES } from '@lunal/shared'
import { afterEach, expect, test, vi } from 'vitest'
import { registerPorts } from '../src/ports.ts'
import { Rpc } from '../src/rpc.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test.each([true, false])('oversized WebSocket messages close only the preview (binary transport %s)', (binary) => {
  const rpc = new Rpc()
  const events = vi.fn().mockReturnValue(true)
  const frames = vi.fn().mockReturnValue(true)
  rpc.attach(events, null, binary ? frames : null)
  const data = new Uint8Array(binary ? MAX_MESSAGE_BYTES : (MAX_MESSAGE_BYTES / 4) * 3)
  expect(rpc.emitWsMessage('socket', data, true)).toBe(false)
  expect(frames).not.toHaveBeenCalled()
  expect(events).toHaveBeenCalledWith('ws.close', expect.objectContaining({ id: 'socket', code: 1009 }))
  expect(rpc.emitWsMessage('other', new Uint8Array([1, 2]), true)).toBe(true)
  if (binary) expect(decodeDaemonFrame(frames.mock.calls[0]![0])).toMatchObject({ id: 'other', binary: true })
  else expect(events).toHaveBeenCalledWith('ws.message', { id: 'other', data: 'AQI=', binary: true })
})

test('binary preview notifications require negotiation on the current connection', () => {
  const rpc = new Rpc()
  const handler = vi.fn()
  const data = new Uint8Array([0, 1, 255])
  rpc.onWsBinary(handler)
  rpc.attach(
    () => true,
    () => true,
  )
  rpc.notifyWsBinary('ws', data, false)
  expect(handler).not.toHaveBeenCalled()
  rpc.attach(
    () => true,
    null,
    () => true,
  )
  rpc.notifyWsBinary('ws', data, false)
  expect(handler).toHaveBeenCalledWith('ws', data, false)
  rpc.attach(null)
  rpc.notifyWsBinary('ws', data, true)
  expect(handler).toHaveBeenCalledTimes(1)
})

test('a cancelled HTTP stream cannot finish on a replacement connection', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async () => new Response('queued body'))
  const rpc = new Rpc()
  registerPorts(rpc)
  const first = vi.fn().mockReturnValue(true)
  const second = vi.fn().mockReturnValue(true)
  rpc.attach(first, null, first, () => 3 * 1024 * 1024)
  const result = await rpc.call('http.request', { id: 'one', port: 10101, method: 'GET', path: '/', headers: [] })
  expect(result.ok).toBe(true)
  await vi.advanceTimersByTimeAsync(20)
  expect(first).not.toHaveBeenCalled()
  rpc.attach(null)
  rpc.attach(second, null, second)
  await vi.advanceTimersByTimeAsync(20)
  expect(second).not.toHaveBeenCalled()
})

test('a paused HTTP response resumes in bounded, ordered chunks', async () => {
  vi.useFakeTimers()
  const bytes = new Uint8Array(600_000)
  bytes[262144] = 7
  bytes[599999] = 8
  vi.stubGlobal('fetch', async () => new Response(bytes))
  const rpc = new Rpc()
  registerPorts(rpc)
  const chunks: Uint8Array[] = []
  let queued = 3 * 1024 * 1024
  const events = vi.fn().mockReturnValue(true)
  rpc.attach(
    events,
    null,
    (frame) => {
      chunks.push(decodeDaemonFrame(frame)!.data)
      return true
    },
    () => queued,
  )
  const result = await rpc.call('http.request', { id: 'two', port: 10102, method: 'GET', path: '/', headers: [] })
  expect(result.ok).toBe(true)
  await vi.advanceTimersByTimeAsync(20)
  expect(chunks).toHaveLength(0)
  queued = 0
  await vi.advanceTimersByTimeAsync(20)
  expect(chunks.every((chunk) => chunk.length <= 256 * 1024)).toBe(true)
  expect(Buffer.concat(chunks).equals(bytes)).toBe(true)
  expect(events).toHaveBeenCalledWith('http.end', { id: 'two' })
})

test('a response core holds back waits, without being read, until it may go on', async () => {
  vi.useFakeTimers()
  let read = 0
  const body = () =>
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (++read > 5) controller.close()
          else controller.enqueue(new Uint8Array(1000))
        },
      },
      { highWaterMark: 0 },
    )
  vi.stubGlobal('fetch', async () => new Response(body()))
  const rpc = new Rpc()
  registerPorts(rpc)
  const events = vi.fn().mockReturnValue(true)
  let passed = 0
  rpc.attach(events, null, () => {
    // Behind from the first piece on.
    if (++passed === 1) rpc.notify('stream.hold', { id: 'slow', on: true })
    return true
  })
  const params = { id: 'slow', port: 10106, method: 'GET', path: '/', headers: [] }
  expect((await rpc.call('http.request', params)).ok).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(passed).toBe(1)
  expect(read).toBeLessThan(4)
  expect(events).not.toHaveBeenCalled()
  rpc.notify('stream.hold', { id: 'slow', on: false })
  await vi.advanceTimersByTimeAsync(20)
  expect(passed).toBe(5)
  expect(events).toHaveBeenCalledWith('http.end', { id: 'slow' })

  // Given up on while it waits: it ends there.
  passed = read = 0
  events.mockClear()
  expect((await rpc.call('http.request', params)).ok).toBe(true)
  await vi.advanceTimersByTimeAsync(20)
  rpc.notify('http.cancel', { id: 'slow' })
  await vi.advanceTimersByTimeAsync(20)
  expect(passed).toBe(1)
  expect(events).not.toHaveBeenCalled()
  // Its id is free again, and isn't held.
  passed = 1
  read = 0
  expect((await rpc.call('http.request', params)).ok).toBe(true)
  await vi.advanceTimersByTimeAsync(20)
  expect(passed).toBe(6)
  rpc.attach(null)
})

test('a pending WebSocket cannot join the next daemon connection', async () => {
  const close = vi.fn()
  let finish!: () => void
  vi.stubGlobal(
    'WebSocket',
    class {
      onopen!: () => void
      close = close
      constructor() {
        finish = () => this.onopen()
      }
    },
  )
  const rpc = new Rpc()
  registerPorts(rpc)
  rpc.attach(() => true)
  const opening = rpc.call('ws.open', { id: 'loading', port: 10103, path: '/', headers: [] })
  rpc.attach(null)
  rpc.attach(() => true)
  finish()
  expect((await opening).ok).toBe(false)
  expect(close).toHaveBeenCalled()
  rpc.attach(null)
})

test('HTTP and WebSocket host preferences survive refusals independently', async () => {
  vi.useFakeTimers()
  const http: string[] = []
  const ws: string[] = []
  let reachable = 'localhost'
  vi.stubGlobal('fetch', async (url: string) => {
    const host = new URL(url).hostname
    http.push(host)
    if (host !== reachable) throw new Error('ECONNREFUSED')
    return new Response(null)
  })
  vi.stubGlobal(
    'WebSocket',
    class {
      onopen!: () => void
      onerror!: () => void
      close() {}
      constructor(url: string) {
        const host = new URL(url).hostname
        ws.push(host)
        queueMicrotask(() => (host === '127.0.0.1' ? this.onopen() : this.onerror()))
      }
    },
  )
  const rpc = new Rpc()
  registerPorts(rpc)
  rpc.attach(() => true)
  const params = { port: 10104, path: '/', headers: [] }
  const request = async () => {
    expect((await rpc.call('http.request', { ...params, id: 'http', method: 'GET' })).ok).toBe(true)
    await vi.runAllTimersAsync()
  }
  await request()
  expect((await rpc.call('ws.open', { ...params, id: 'ws1' })).ok).toBe(true)
  await request()
  expect((await rpc.call('ws.open', { ...params, id: 'ws2' })).ok).toBe(true)
  expect(http).toEqual(['localhost', 'localhost'])
  expect(ws).toEqual(['localhost', '127.0.0.1', '127.0.0.1'])
  reachable = '127.0.0.1'
  await request()
  await request()
  expect(http.slice(2)).toEqual(['localhost', '127.0.0.1', '127.0.0.1'])
  rpc.attach(null)
})

test.each(['http.request', 'ws.open'] as const)('%s validates the ID before any binary callbacks', async (method) => {
  const rpc = new Rpc()
  registerPorts(rpc)
  const result = await rpc.call(method, { id: 'é', port: 10105, method: 'GET', path: '/', headers: [] })
  expect(result).toMatchObject({ ok: false, error: { code: 'invalid_params' } })
})

test('a server can send its greeting and close as soon as the handshake finishes', async () => {
  vi.stubGlobal(
    'WebSocket',
    class {
      onopen!: () => void
      onmessage?: (event: { data: string }) => void
      onclose!: (event: { code: number; reason: string }) => void
      constructor() {
        queueMicrotask(() => {
          this.onopen()
          this.onmessage?.({ data: 'hello' })
          this.onclose({ code: 3001, reason: 'done' })
        })
      }
    },
  )
  const rpc = new Rpc()
  registerPorts(rpc)
  const events: unknown[] = []
  rpc.attach(
    (name, data) => {
      events.push([name, data])
      return true
    },
    null,
    (frame) => {
      events.push(decodeDaemonFrame(frame))
      return true
    },
  )
  expect((await rpc.call('ws.open', { id: 'hi', port: 10106, path: '/', headers: [] })).ok).toBe(true)
  expect(events).toEqual([
    { kind: 'ws.message', id: 'hi', binary: false, data: new TextEncoder().encode('hello') },
    ['ws.close', { id: 'hi', code: 3001, reason: 'done' }],
  ])
})

test('closing a local socket uses a valid code and at most 123 UTF-8 bytes', async () => {
  const close = vi.fn()
  vi.stubGlobal(
    'WebSocket',
    class {
      onopen!: () => void
      close = close
      constructor() {
        queueMicrotask(() => this.onopen())
      }
    },
  )
  const rpc = new Rpc()
  registerPorts(rpc)
  rpc.attach(() => true)
  for (const code of [1000, 1004, 1006, 1009, 1015, 2049, 3001, 4999, 5000]) {
    const id = 'close-' + code
    expect((await rpc.call('ws.open', { id, port: 10107, path: '/', headers: [] })).ok).toBe(true)
    rpc.notify('ws.close', { id, code, reason: '😀'.repeat(31) })
    expect(close).toHaveBeenLastCalledWith([1000, 1009, 3001, 4999].includes(code) ? code : 1000, '😀'.repeat(30))
  }
})
