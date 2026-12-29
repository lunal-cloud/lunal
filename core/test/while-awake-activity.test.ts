import { beforeEach, describe, expect, test, vi } from 'vitest'

/*
 * Activity is recorded durably on every real call (even inside an already
 * extended deadline), while cleanup's own calls (countsAsUse: false) leave the
 * idle clock alone so their snapshots still count as idle time.
 */

const MINUTE = 60_000
const state = vi.hoisted(() => ({
  keepAwake: undefined as undefined | ((ms: number) => Promise<void>),
  pause: undefined as undefined | (() => Promise<void>),
  calls: 0,
  timeouts: [] as number[],
  latestActiveAt: null as Date | null,
  liveGate: null as Promise<void> | null,
  sandboxStatus: 'RUNNING',
  updates: [] as unknown[],
}))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUniqueOrThrow: async () => ({ sandboxIdleMinutes: 15 }) },
    sandbox: {
      findFirst: async ({ where }: { where: { id: string } }) => {
        if (state.liveGate) await state.liveGate
        return {
          id: where.id,
          userId: 'u1',
          credentialId: 'k1',
          provider: 'fake',
          externalId: 'box',
          status: state.sandboxStatus,
        }
      },
      findUnique: async () => ({ lastActiveAt: state.latestActiveAt ?? new Date(), status: state.sandboxStatus }),
      updateMany: async (args: unknown) => {
        state.updates.push(args)
        return { count: 1 }
      },
    },
  },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'k1', provider: 'fake' }),
  requireProvider: () => ({
    info: { name: 'Fake' },
    getState: async () => 'RUNNING',
    exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    ...(state.pause && { pause: () => state.pause!() }),
    ...(state.keepAwake && {
      keepAwake: (_credentials: unknown, _externalId: unknown, ms: number) => {
        state.calls++
        state.timeouts.push(ms)
        return state.keepAwake!(ms)
      },
    }),
  }),
  revealCredentials: () => ({}),
  credentialSizes: {},
  markCredentialInvalid: vi.fn(),
  noteSizeRejected: vi.fn(),
}))
vi.mock('../src/services/daemon-gateway.js', () => ({ daemonStatus: () => ({ connected: true }), disconnectDaemon: vi.fn() }))

const { execOnProvider, isSandboxBusy, pauseOnProvider, sandboxToucher, withSandboxAwake } =
  await import('../src/services/sandbox-service.ts')

beforeEach(() => {
  state.updates = []
  state.calls = 0
  state.timeouts = []
  state.keepAwake = undefined
  state.pause = undefined
  state.latestActiveAt = null
  state.liveGate = null
  state.sandboxStatus = 'RUNNING'
})

const activeUpdates = () => state.updates.filter((args) => (args as { data: { lastActiveAt?: Date } }).data.lastActiveAt instanceof Date)

describe('withSandboxAwake activity', () => {
  test('records use once per burst, even when the deadline is already fresh', async () => {
    state.keepAwake = async () => {}
    await withSandboxAwake('u1', 's1', 1_000, async () => {})
    await withSandboxAwake('u1', 's1', 1_000, async () => {})
    expect(activeUpdates()).toHaveLength(1) // coalesced per sandbox
    expect(state.calls).toBe(1)
  })

  test('coalesces activity writes per sandbox, with a trailing write after the burst', async () => {
    vi.useFakeTimers()
    try {
      state.keepAwake = async () => {}
      await withSandboxAwake('u1', 's13', 1_000, async () => {})
      await withSandboxAwake('u1', 's13', 1_000, async () => {})
      expect(activeUpdates()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(activeUpdates()).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test('providers without keepAwake record use and count as busy while in flight', async () => {
    let busyInside = false
    await withSandboxAwake('u1', 's2', 1_000, async () => {
      busyInside = isSandboxBusy('s2')
    })
    expect(busyInside).toBe(true)
    expect(isSandboxBusy('s2')).toBe(false)
    await withSandboxAwake('u1', 's2', 1_000, async () => {})
    expect(activeUpdates()).toHaveLength(1)
  })

  test('sandboxToucher coalesces a burst and keeps its last touch', async () => {
    vi.useFakeTimers()
    try {
      const touch = await sandboxToucher('u1', 's14')
      touch()
      touch()
      await vi.advanceTimersByTimeAsync(0)
      expect(activeUpdates()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(activeUpdates()).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test('activity never sets RUNNING; a resumed sandbox does once keepAwake succeeds', async () => {
    state.sandboxStatus = 'STOPPED'
    state.keepAwake = async () => {}
    await withSandboxAwake('u1', 's15', 1_000, async () => {})
    expect(activeUpdates()).toHaveLength(1)
    expect((activeUpdates()[0] as { data: unknown }).data).not.toHaveProperty('status')
    const statusWrites = state.updates.filter((args) => (args as { data: { status?: string } }).data.status === 'RUNNING')
    expect(statusWrites).toHaveLength(1)
    expect(statusWrites[0]).toMatchObject({
      where: { id: 's15', userId: 'u1', status: { in: ['STARTING', 'STOPPED'] } },
      data: { status: 'RUNNING' },
    })
  })

  test('execOnProvider passes countsAsUse through to the activity touch', async () => {
    await execOnProvider('u1', 's5', { command: 'true', timeoutMs: 1_000 }, { countsAsUse: false })
    expect(activeUpdates()).toHaveLength(0)
    await execOnProvider('u1', 's5', { command: 'true', timeoutMs: 1_000 })
    expect(activeUpdates()).toHaveLength(1)
  })

  test('background calls are neither busy nor use', async () => {
    state.keepAwake = async () => {}
    let busyInside = false
    await withSandboxAwake(
      'u1',
      's16',
      1_000,
      async () => {
        busyInside = isSandboxBusy('s16')
      },
      { background: true },
    )
    expect(busyInside).toBe(false)
    expect(isSandboxBusy('s16')).toBe(false)
    expect(activeUpdates()).toHaveLength(0)
    expect(state.calls).toBe(0) // background work doesn't hold the VM awake
  })

  test('execOnProvider records RUNNING only for a live STARTING/STOPPED row', async () => {
    state.sandboxStatus = 'STOPPED'
    await execOnProvider('u1', 's17', { command: 'true', timeoutMs: 1_000 })
    const statusWrites = state.updates.filter((args) => (args as { data: { status?: string } }).data.status === 'RUNNING')
    expect(statusWrites).toHaveLength(1)
    expect(statusWrites[0]).toMatchObject({ where: { id: 's17', userId: 'u1', status: { in: ['STARTING', 'STOPPED'] } } })
  })

  test('pauseOnProvider skips a sandbox with a call in flight', async () => {
    state.keepAwake = async () => {}
    let finishCall!: () => void
    let ran = false
    const call = withSandboxAwake('u1', 's18', 1_000, async () => {
      ran = true
      await new Promise<void>((resolve) => (finishCall = resolve))
    })
    await vi.waitFor(() => expect(ran).toBe(true))
    const active = new Date(Date.now())
    state.latestActiveAt = active
    const sandbox = { id: 's18', credentialId: 'k1', provider: 'fake', externalId: 'box', lastActiveAt: active } as never
    await expect(pauseOnProvider('u1', sandbox)).resolves.toBe(false)
    expect(state.pause).toBeUndefined() // never paused
    finishCall()
    await call
  })

  test('cleanup calls with countsAsUse: false leave the idle clock alone but still set the deadline', async () => {
    state.keepAwake = async () => {}
    await withSandboxAwake('u1', 's3', 1_000, async () => {}, { countsAsUse: false })
    await withSandboxAwake('u1', 's3', 1_000, async () => {}, { countsAsUse: false })
    expect(activeUpdates()).toHaveLength(0)
    expect(state.calls).toBe(1)
  })

  test('the deadline is published only after keepAwake resolves', async () => {
    let release!: () => void
    state.keepAwake = () => new Promise<void>((resolve) => (release = resolve))
    const first = withSandboxAwake('u1', 's4', 60_000, async () => {})
    await vi.waitFor(() => expect(release).toBeDefined())
    let secondDone = false
    const second = withSandboxAwake('u1', 's4', 0, async () => {
      secondDone = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    // The concurrent caller doesn't see a deadline until the first keepAwake resolves.
    expect(secondDone).toBe(false)
    release()
    await Promise.all([first, second])
    expect(secondDone).toBe(true)
  })

  test('a concurrent shorter call does not shorten a longer call hold', async () => {
    const resolvers: (() => void)[] = []
    state.keepAwake = () => new Promise<void>((resolve) => resolvers.push(resolve))
    const slow = withSandboxAwake('u1', 's7', 5 * MINUTE, async () => {})
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    let finishQuick!: () => void
    const quick = withSandboxAwake('u1', 's7', 0, () => new Promise<void>((resolve) => (finishQuick = resolve)))
    await new Promise((resolve) => setTimeout(resolve, 10))
    resolvers.shift()!()
    // While a call is still running, the quick call does not shorten the slow call's hold.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(state.timeouts).toHaveLength(1)
    expect(state.timeouts[0]).toBeGreaterThanOrEqual((5 + 15) * MINUTE)
    finishQuick()
    await Promise.all([slow, quick])
  })

  test('withSandboxAwake is busy and records use before resolving the live sandbox', async () => {
    let releaseLive!: () => void
    state.liveGate = new Promise<void>((resolve) => (releaseLive = resolve))
    let ran = false
    const call = withSandboxAwake('u1', 's12', 1_000, async () => {
      ran = true
    })
    expect(isSandboxBusy('s12')).toBe(true)
    await vi.waitFor(() => expect(activeUpdates()).toHaveLength(1))
    expect(ran).toBe(false)
    releaseLive()
    await call
    expect(ran).toBe(true)
    expect(isSandboxBusy('s12')).toBe(false)
  })

  test('a concurrent call extends again after a pending idle shrink instead of trusting the old deadline', async () => {
    // Mock sandbox has pauseWhenIdle false, so idle includes RETIRE_MARGIN_MS.
    const IDLE = 15 * MINUTE + 20 * MINUTE
    const resolvers: (() => void)[] = []
    state.keepAwake = () => new Promise<void>((resolve) => resolvers.push(resolve))
    const first = withSandboxAwake('u1', 's10', 30 * MINUTE, async () => {})
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    resolvers.shift()!()
    await first
    // The first call's finally started the idle shrink; wait for its keepAwake call.
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    expect(state.timeouts[0]).toBeGreaterThanOrEqual(30 * MINUTE + IDLE)
    let finishSecond!: () => void
    const second = withSandboxAwake('u1', 's10', 5 * MINUTE, () => new Promise<void>((resolve) => (finishSecond = resolve)))
    await new Promise((resolve) => setTimeout(resolve, 10))
    resolvers.shift()!() // shrink completes (the shorter idle hold)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    expect(state.timeouts[1]).toBeGreaterThanOrEqual(IDLE) // the shrink's hold
    expect(state.timeouts[1]).toBeLessThan(IDLE + 5 * MINUTE)
    expect(state.timeouts[2]).toBeGreaterThanOrEqual(IDLE + 5 * MINUTE) // the waiting call re-extends
    resolvers.shift()!()
    finishSecond()
    await second
  })

  test('pauseOnProvider resumes when a call arrived while pausing', async () => {
    state.keepAwake = async () => {}
    const lastActiveAt = new Date(Date.now())
    state.latestActiveAt = lastActiveAt
    state.pause = async () => {
      state.latestActiveAt = new Date(Date.now() + 1_000)
    }
    const sandbox = {
      id: 's8',
      credentialId: 'k1',
      provider: 'fake',
      externalId: 'box',
      lastActiveAt,
    } as never
    await expect(pauseOnProvider('u1', sandbox)).resolves.toBe(false)
    expect(state.calls).toBe(1)
  })

  test('a call arriving during pause waits behind the pause and runs after resume', async () => {
    let releasePause!: () => void
    state.keepAwake = async () => {}
    state.pause = () => new Promise<void>((resolve) => (releasePause = resolve))
    const active = new Date(Date.now())
    state.latestActiveAt = active
    const sandbox = {
      id: 's11',
      credentialId: 'k1',
      provider: 'fake',
      externalId: 'box',
      lastActiveAt: active,
    } as never
    const pausing = pauseOnProvider('u1', sandbox)
    await vi.waitFor(() => expect(releasePause).toBeDefined())
    let ran = false
    const call = withSandboxAwake('u1', 's11', 1_000, async () => {
      ran = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ran).toBe(false)
    releasePause()
    await Promise.all([pausing, call])
    expect(ran).toBe(true)
    expect(state.calls).toBeGreaterThanOrEqual(2) // resumed, then extended for the waiting call
  })

  test('pauseOnProvider marks a quiet sandbox stopped', async () => {
    state.keepAwake = async () => {}
    state.pause = async () => {}
    const active = new Date(Date.now())
    state.latestActiveAt = active
    const sandbox = {
      id: 's9',
      credentialId: 'k1',
      provider: 'fake',
      externalId: 'box',
      lastActiveAt: active,
    } as never
    await expect(pauseOnProvider('u1', sandbox)).resolves.toBe(true)
    expect(state.calls).toBe(0)
    expect(state.updates.at(-1)).toMatchObject({ data: { status: 'STOPPED' } })
  })

  test('pauseOnProvider marks the row stopped even if activity raced the pause', async () => {
    // No keepAwake: the provider can't resume, so the row must still follow the paused VM.
    state.pause = async () => {
      state.latestActiveAt = new Date(Date.now() + 1_000)
    }
    const active = new Date(Date.now())
    state.latestActiveAt = active
    const sandbox = {
      id: 's19',
      credentialId: 'k1',
      provider: 'fake',
      externalId: 'box',
      lastActiveAt: active,
    } as never
    await expect(pauseOnProvider('u1', sandbox)).resolves.toBe(true)
    expect(state.updates.at(-1)).toMatchObject({ where: { id: 's19', status: 'RUNNING' }, data: { status: 'STOPPED' } })
  })

  test('a call on an already-RUNNING row writes no status', async () => {
    state.sandboxStatus = 'RUNNING'
    await withSandboxAwake('u1', 's20', 1_000, async () => {})
    const statusWrites = state.updates.filter((args) => (args as { data: { status?: string } }).data.status === 'RUNNING')
    expect(statusWrites).toHaveLength(0)
  })

  test('a toucher records use but writes no status', async () => {
    vi.useFakeTimers()
    try {
      state.sandboxStatus = 'STOPPED'
      const touch = await sandboxToucher('u1', 's21')
      touch()
      await vi.advanceTimersByTimeAsync(0)
      expect(activeUpdates()).toHaveLength(1)
      const statusWrites = state.updates.filter((args) => (args as { data: { status?: string } }).data.status === 'RUNNING')
      expect(statusWrites).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
