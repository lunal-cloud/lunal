import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SandboxProvider } from '../src/sandbox/types.js'

const MINUTE = 60_000
const credentials = { apiKey: 'key', workspace: 'ws' }
const HOLD_NAME = /^lunal-awake-/

interface HoldRequest {
  name: string
  command: string
  keepAlive?: boolean
  timeout?: number
  waitForCompletion?: boolean
}

interface Process {
  name: string
  command: string
  keepAlive: boolean
  endsAt: number
  ended: boolean
  killed: boolean
  waiters: (() => void)[]
}

interface FakeOptions {
  /** Delays each POST /process in turn, to land holds out of order. */
  delays?: number[]
  /** Fails the nth GET /process (1-based), e.g. the numbering or cleanup list. */
  listFails?: (attempt: number) => boolean
  /** Fails killing a hold, to exercise a real kill failure. */
  killFails?: (name: string) => boolean
  /** Ends a hold right before its kill, so Blaxel answers 404. */
  finishBeforeKill?: (name: string) => boolean
}

/**
 * A sandbox on Blaxel, as far as keepAwake uses it: its processes, and when it
 * would go to standby (once no running process is marked keepAlive). Processes
 * end on a timer, like `sleep` counting machine uptime, so moving the server's
 * clock back cannot bring a finished hold back.
 */
const fakeSandbox = ({ delays = [], listFails, killFails, finishBeforeKill }: FakeOptions = {}) => {
  const processes: Process[] = []
  const posts: HoldRequest[] = []
  const events: string[] = []
  let listAttempt = 0

  const running = (process: Process) => !process.killed && !process.ended
  const finish = (process: Process) => {
    if (process.ended) return
    process.ended = true
    for (const resolve of process.waiters) resolve()
    process.waiters = []
  }

  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host === 'api.blaxel.ai') return Response.json({ metadata: { name: 'box', url: 'https://box.example' }, status: 'DEPLOYED' })
    if (init.method === 'POST' && url.pathname === '/process') {
      const delay = delays.shift()
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      const body = JSON.parse(String(init.body)) as HoldRequest
      posts.push(body)
      // Blaxel refuses a second live process with the same name.
      if (body.name && processes.some((process) => process.name === body.name && running(process)))
        return Response.json({ error: 'already exists' }, { status: 400 })
      const seconds = Number(/^sleep (\d+)$/.exec(body.command)?.[1] ?? 0)
      // With keepAlive, Blaxel defaults timeout to 600s; 0 means no auto-kill.
      const timeout = body.timeout ?? (body.keepAlive ? 600 : Infinity)
      const limit = timeout > 0 ? timeout : Infinity
      const endsAt = Date.now() + Math.min(seconds, limit) * 1000
      const process: Process = {
        name: body.name ?? `proc-${processes.length}`,
        command: body.command,
        keepAlive: body.keepAlive ?? false,
        endsAt,
        ended: false,
        killed: false,
        waiters: [],
      }
      processes.push(process)
      events.push(`start:${process.name}`)
      if (Number.isFinite(endsAt)) setTimeout(() => finish(process), Math.max(0, endsAt - Date.now()))
      if (body.waitForCompletion && !process.ended) await new Promise<void>((resolve) => process.waiters.push(resolve))
      return Response.json({})
    }
    if (init.method === 'GET' && url.pathname === '/process') {
      if (listFails?.(++listAttempt)) return Response.json({ error: 'no' }, { status: 500 })
      return Response.json(
        processes.map((process) => ({
          name: process.name,
          status: process.killed ? 'killed' : running(process) ? 'running' : 'completed',
        })),
      )
    }
    const kill = /^\/process\/([^/]+)\/kill$/.exec(url.pathname)
    const target = init.method === 'DELETE' && kill ? processes.find((process) => process.name === kill[1]) : undefined
    if (!target || !running(target)) return Response.json({ error: 'not found' }, { status: 404 })
    if (finishBeforeKill?.(target.name)) finish(target)
    if (!running(target)) return Response.json({ error: 'not found' }, { status: 404 })
    if (killFails?.(target.name)) return Response.json({ error: 'kill failed' }, { status: 500 })
    target.killed = true
    events.push(`kill:${target.name}`)
    finish(target)
    return Response.json({})
  })
  return {
    posts,
    events,
    lists: () => listAttempt,
    holds: () => processes.filter((process) => HOLD_NAME.test(process.name)),
    add: (name: string) =>
      processes.push({ name, command: 'agent', keepAlive: false, endsAt: Infinity, ended: false, killed: false, waiters: [] }),
    /** A finished hold left in Blaxel's process list by an earlier server. */
    addFinished: (name: string) =>
      processes.push({ name, command: 'sleep 1', keepAlive: true, endsAt: Date.now(), ended: true, killed: false, waiters: [] }),
    isRunning: (name: string) => processes.some((process) => process.name === name && running(process)),
    /** How long it stays up from now. */
    awakeFor: () =>
      Math.max(0, ...processes.filter((process) => process.keepAlive && running(process)).map((process) => process.endsAt - Date.now())),
  }
}

/** Fresh module per test, so numbering state from 'box' never carries over. */
let blaxelProvider: SandboxProvider
const keepAwake = (ms: number) => blaxelProvider.keepAwake!(credentials, 'box', ms)

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') })
  vi.resetModules()
  ;({ blaxelProvider } = await import('../src/sandbox/providers/blaxel.ts'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Blaxel keepAwake', () => {
  test('the shell holds for one second and exits within five', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(1_000)
    const start = performance.now()
    const result = spawnSync('/bin/sh', ['-c', sandbox.posts[0]!.command], { timeout: 5_000, killSignal: 'SIGKILL' })
    const elapsed = performance.now() - start
    expect(result.status).toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(1_000)
  }, 6_000)

  test('keeps the sandbox up for as long as asked, then lets it go', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(16 * MINUTE)
    expect(sandbox.awakeFor()).toBe(16 * MINUTE)
    vi.advanceTimersByTime(16 * MINUTE - 1)
    expect(sandbox.isRunning(sandbox.posts[0]!.name)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(sandbox.isRunning(sandbox.posts[0]!.name)).toBe(false)
    expect(sandbox.awakeFor()).toBe(0)
  })

  test('asks for a non-blocking hold with an explicit timeout', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(16 * MINUTE)
    expect(sandbox.posts[0]).toMatchObject({
      command: `sleep ${16 * 60}`,
      keepAlive: true,
      timeout: 16 * 60 + 60,
      waitForCompletion: false,
    })
  })

  test('a later call extends it', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(5 * MINUTE)
    vi.advanceTimersByTime(4 * MINUTE)
    await keepAwake(5 * MINUTE)
    expect(sandbox.awakeFor()).toBe(5 * MINUTE)
    vi.advanceTimersByTime(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(3 * MINUTE)
    vi.advanceTimersByTime(3 * MINUTE)
    expect(sandbox.awakeFor()).toBe(0)
  })

  test('a later call shortens it', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(60 * MINUTE)
    await keepAwake(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
    vi.advanceTimersByTime(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(0)
  })

  test.each([
    ['shorter', 60, 2],
    ['longer', 2, 60],
  ])('of two overlapping calls the latest wins, even when it starts first (%s)', async (_which, first, second) => {
    const sandbox = fakeSandbox({ delays: [1_000, 0] })
    const calls = Promise.all([keepAwake(first * MINUTE), keepAwake(second * MINUTE)])
    await vi.advanceTimersByTimeAsync(1_000)
    await calls
    expect(sandbox.posts.map(({ command }) => command)).toEqual([`sleep ${second * 60}`, `sleep ${first * 60}`])
    expect(sandbox.awakeFor()).toBe(second * MINUTE - 1_000)
    vi.advanceTimersByTime(second * MINUTE - 1_000)
    expect(sandbox.awakeFor()).toBe(0)
  })

  test('an older call that lands after the latest hold has ended does not bring it back', async () => {
    const sandbox = fakeSandbox({ delays: [90_000, 0] })
    const calls = Promise.all([keepAwake(60 * MINUTE), keepAwake(MINUTE)])
    await vi.advanceTimersByTimeAsync(90_000)
    await calls
    expect(sandbox.awakeFor()).toBe(0)
  })

  test('the server’s clock going back does not make an older call the latest', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(60 * MINUTE)
    vi.setSystemTime(Date.now() - 30_000)
    await keepAwake(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('a second server whose clock is behind finished holds does not kill its own hold', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(MINUTE)
    vi.advanceTimersByTime(2 * MINUTE)
    vi.setSystemTime(Date.now() - 30 * MINUTE)
    vi.resetModules()
    const { blaxelProvider: serverB } = await import('../src/sandbox/providers/blaxel.ts')
    await serverB.keepAwake!(credentials, 'box', 2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('two servers numbering together tie, so neither kills the other until the next call clears both', async () => {
    const sandbox = fakeSandbox()
    vi.resetModules()
    const { blaxelProvider: serverA } = await import('../src/sandbox/providers/blaxel.ts')
    vi.resetModules()
    const { blaxelProvider: serverB } = await import('../src/sandbox/providers/blaxel.ts')
    await Promise.all([serverA.keepAwake!(credentials, 'box', 5 * MINUTE), serverB.keepAwake!(credentials, 'box', 2 * MINUTE)])
    expect(sandbox.posts.map((post) => /^lunal-awake-(\d+)/.exec(post.name)?.[1])).toEqual(['1', '1'])
    expect(sandbox.events.filter((event) => event.startsWith('kill:'))).toEqual([])
    expect(sandbox.awakeFor()).toBe(5 * MINUTE)
    // A later call numbers above both and clears them.
    await keepAwake(MINUTE)
    expect(sandbox.events.filter((event) => event.startsWith('kill:'))).toHaveLength(2)
    expect(sandbox.awakeFor()).toBe(MINUTE)
  })

  test('numbers above finished old-format holds (no suffix)', async () => {
    const sandbox = fakeSandbox()
    const oldNumber = 1_797_864_000_000 // ahead of this test's clock, as a real server's Date.now() was
    sandbox.addFinished(`lunal-awake-${oldNumber}`)
    await keepAwake(2 * MINUTE)
    expect(sandbox.posts[0]!.name).toMatch(new RegExp(`^lunal-awake-${oldNumber + 1}-[a-z0-9]{8}$`))
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('kills a running old-format hold (no suffix)', async () => {
    const sandbox = fakeSandbox()
    const old = 'lunal-awake-1000000000000'
    sandbox.add(old)
    await keepAwake(2 * MINUTE)
    expect(sandbox.isRunning(old)).toBe(false)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('starts the new hold before killing older ones', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(5 * MINUTE)
    await keepAwake(2 * MINUTE)
    const lastStart = sandbox.events.reduce((last, event, index) => (event.startsWith('start:') ? index : last), -1)
    const firstKill = sandbox.events.findIndex((event) => event.startsWith('kill:'))
    expect(firstKill).toBeGreaterThan(lastStart)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('leaves the sandbox’s other processes running', async () => {
    const sandbox = fakeSandbox()
    sandbox.add('lunal-daemon')
    await keepAwake(5 * MINUTE)
    await keepAwake(5 * MINUTE)
    expect(sandbox.isRunning('lunal-daemon')).toBe(true)
  })

  test('still keeps it up when the older holds cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sandbox = fakeSandbox({ listFails: (attempt) => attempt === 2 })
    await keepAwake(5 * MINUTE)
    expect(warn).toHaveBeenCalledWith('[blaxel] older holds', 'box', 'no')
    expect(sandbox.awakeFor()).toBe(5 * MINUTE)
  })

  test('a failed numbering list does not start a hold that the cleanup list would kill', async () => {
    const sandbox = fakeSandbox({ listFails: (attempt) => attempt === 1 })
    sandbox.addFinished('lunal-awake-100-deadbeef')
    await expect(keepAwake(2 * MINUTE)).rejects.toThrow('no')
    expect(sandbox.posts).toHaveLength(0)
    expect(sandbox.events).toEqual([])
    // The next call numbers above the finished hold and keeps the sandbox up.
    await keepAwake(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('a hold that finishes between the list and the kill does not warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let doomed = ''
    const sandbox = fakeSandbox({ finishBeforeKill: (name) => name === doomed })
    await keepAwake(5 * MINUTE)
    doomed = sandbox.holds()[0]!.name
    await keepAwake(2 * MINUTE)
    expect(warn).not.toHaveBeenCalled()
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('warns about a failed kill, with its reason, and keeps the new hold', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sandbox = fakeSandbox({ killFails: () => true })
    await keepAwake(5 * MINUTE)
    await keepAwake(2 * MINUTE)
    // The older hold could not be killed, so the sandbox stays up until it ends.
    expect(sandbox.awakeFor()).toBe(5 * MINUTE)
    expect(warn).toHaveBeenCalledWith('[blaxel] older holds', 'box', 'kill failed')
  })

  test.each([0, -5_000])('clamps a short duration (%s) to one second', async (ms) => {
    const sandbox = fakeSandbox()
    await keepAwake(ms)
    expect(sandbox.posts[0]).toMatchObject({ command: 'sleep 1', keepAlive: true, timeout: 61, waitForCompletion: false })
    expect(sandbox.awakeFor()).toBe(1_000)
  })

  test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('rejects a non-finite duration (%s)', async (ms) => {
    const sandbox = fakeSandbox()
    await expect(keepAwake(ms)).rejects.toThrow(`invalid keepAwake duration: ${ms}`)
    expect(sandbox.posts).toHaveLength(0)
    expect(sandbox.lists()).toBe(0)
  })
})
