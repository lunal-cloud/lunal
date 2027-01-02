import { describe, expect, test, vi } from 'vitest'
import { TerminalPacer } from '../src/terminal-flow.ts'

const KB = 1024
const chunk = (bytes: number) => new Uint8Array(bytes)

const pacer = () => {
  const out = { send: vi.fn<(chunk: Uint8Array) => void>(), resync: vi.fn<() => void>() }
  return { out, pacer: new TerminalPacer(out) }
}

describe('TerminalPacer', () => {
  test('sends output straight through while the browser keeps up', () => {
    const { out, pacer: p } = pacer()
    p.push(chunk(100 * KB))
    p.push(chunk(100 * KB))
    expect(out.send).toHaveBeenCalledTimes(2)
  })

  test('holds output past the high-water mark until the browser catches up', () => {
    const { out, pacer: p } = pacer()
    p.push(chunk(257 * KB)) // sent, and now over 256 KB unacked
    p.push(chunk(10 * KB))
    p.push(chunk(20 * KB))
    expect(out.send).toHaveBeenCalledTimes(1)

    p.ack(100 * KB) // 157 KB unacked: still above the low-water mark
    expect(out.send).toHaveBeenCalledTimes(1)

    p.ack(100 * KB) // 57 KB: below 64 KB, so the held chunks go, in order
    expect(out.send.mock.calls.map(([c]) => c.length)).toEqual([257 * KB, 10 * KB, 20 * KB])
    expect(out.resync).not.toHaveBeenCalled()
  })

  test('drops output until a new screen it asked for is there', () => {
    const { out, pacer: p } = pacer()
    p.push(chunk(257 * KB))
    for (let i = 0; i < 11; i++) p.push(chunk(100 * KB))
    p.ack(257 * KB)
    // On its way: what's printed meanwhile is in it, and it's asked for once.
    p.push(chunk(KB))
    p.ack(KB)
    p.drain()
    expect(out.resync).toHaveBeenCalledTimes(1)
    expect(out.send).toHaveBeenCalledTimes(1)
    p.reset()
    p.replayed(50 * KB)
    p.push(chunk(2 * KB))
    expect(out.send.mock.calls.map(([c]) => c.length)).toEqual([257 * KB, 2 * KB])
  })

  test('skips ahead with a resync once too much is held', () => {
    const { out, pacer: p } = pacer()
    p.push(chunk(257 * KB))
    for (let i = 0; i < 11; i++) p.push(chunk(100 * KB)) // over 1 MB held
    p.ack(257 * KB)
    expect(out.send).toHaveBeenCalledTimes(1)
    expect(out.resync).toHaveBeenCalledTimes(1)
  })

  test('drain sends everything held regardless of acks', () => {
    const { out, pacer: p } = pacer()
    p.push(chunk(257 * KB))
    p.push(chunk(1))
    p.push(chunk(2))
    p.drain()
    expect(out.send.mock.calls.map(([c]) => c.length)).toEqual([257 * KB, 1, 2])
    p.push(chunk(3)) // reset: sent straight away
    expect(out.send).toHaveBeenCalledTimes(4)
  })

  test('replayed bytes count toward what the browser owes', () => {
    const { out, pacer: p } = pacer()
    p.replayed(300 * KB)
    p.push(chunk(1))
    expect(out.send).not.toHaveBeenCalled()
  })

  test('an ack never drives the count below zero', () => {
    const { out, pacer: p } = pacer()
    p.ack(10 * KB * KB)
    p.push(chunk(257 * KB))
    p.push(chunk(1))
    expect(out.send).toHaveBeenCalledTimes(1)
  })
})
