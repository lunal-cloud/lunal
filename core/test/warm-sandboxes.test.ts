import { beforeEach, expect, test, vi } from 'vitest'
import type { Environment, Sandbox } from '../src/generated/prisma/client.js'

/* A sandbox got ready while a task is typed: who gets it, and that none is left running for nobody. */

const MINUTE = 60_000
const calls = vi.hoisted(() => ({
  start: null as unknown as ReturnType<typeof vi.fn>,
  destroyed: [] as string[],
  updates: [] as object[],
  history: false,
}))
let made = 0
calls.start = vi.fn()
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    sandbox: { update: async (input: { where: { id: string } }) => (calls.updates.push(input), { id: input.where.id, taken: true }) },
    task: { update: async (input: object) => void calls.updates.push(input) },
    $transaction: (steps: Promise<unknown>[]) => Promise.all(steps),
  },
}))
vi.mock('../src/services/agent-run-service.js', () => ({ installAgentAhead: vi.fn() }))
vi.mock('../src/services/daemon-service.js', () => ({ ensureDaemon: vi.fn(async () => {}) }))
vi.mock('../src/services/git-login.js', () => ({ ensureGitLogin: async () => {} }))
vi.mock('../src/services/sandbox-service.js', () => ({
  ACTIVE_STATUSES: [],
  destroySandbox: async (_user: string, id: string) => void calls.destroyed.push(id),
}))
const repoCalls = vi.hoisted(() => ({ prepare: vi.fn(), branch: vi.fn() }))
vi.mock('../src/services/repo-service.js', () => ({
  historyUnderWay: () => calls.history,
  prepareRepos: repoCalls.prepare,
  startWorkBranch: repoCalls.branch,
}))
const scripts = vi.hoisted(() => ({ run: vi.fn(async () => {}), start: vi.fn(async () => {}), forget: vi.fn(async () => {}), busy: false }))
vi.mock('../src/services/script-service.js', () => ({
  runEnvironmentScripts: scripts.run,
  startEnvironmentScripts: scripts.start,
  forgetScripts: scripts.forget,
  scriptsUnderWay: () => scripts.busy,
}))
vi.mock('../src/services/start-sandbox.js', () => ({
  startSandbox: calls.start,
  cloneWork: async (_user: string, sandbox: Sandbox, _repos: object, phase: (phase: string) => Promise<unknown>) => {
    await phase('Cloning org/app')
    return sandbox
  },
  writeEnvFiles: async () => {},
}))
const { releaseSpares } = await import('../src/services/spare-sandboxes.js')
const { takeWarm, warmUp } = await import('../src/services/warm-sandboxes.js')

const picks = (over: object = {}) => ({
  credentialId: 'key',
  size: null,
  os: null,
  environment: { id: 'env', updatedAt: new Date(0), startDuringSetup: false } as unknown as Environment,
  repos: [{ fullName: 'org/app', baseBranch: null }],
  ...over,
})
/** Each test's own user: what's kept is by user. */
let user = ''
let users = 0
const phases: string[] = []
const take = (over = {}, message?: string) => takeWarm(user, 'task', picks(over), async (phase) => phases.push(phase), message)
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  user = `u${++users}`
  calls.destroyed = []
  calls.updates = []
  calls.history = false
  scripts.busy = false
  phases.length = 0
  calls.start.mockImplementation(async (_user: string, { onId }: { onId: (id: string) => void }) => {
    const id = `s${++made}`
    onId(id)
    return { id }
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

test('one is made for all the typing, and the task with the same picks takes it as its own', async () => {
  expect(warmUp(user, picks(), 'agent')).toBe(true)
  await vi.advanceTimersByTimeAsync(4 * MINUTE)
  expect(warmUp(user, picks(), 'agent')).toBe(true)
  await vi.advanceTimersByTimeAsync(4 * MINUTE)
  expect(calls.start).toHaveBeenCalledOnce()
  expect(scripts.run).toHaveBeenCalledOnce()
  const taken = await take()
  expect(taken).toMatchObject({ id: `s${made}`, taken: true })
  expect(calls.updates).toEqual([
    { where: { id: `s${made}` }, data: { purpose: null } },
    { where: { id: 'task' }, data: { sandboxId: `s${made}` } },
  ])
  // It's the task's now: no timer or shortage of room ends it, and no other task gets it.
  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect(await releaseSpares(user, 'key')).toBe(false)
  expect(calls.destroyed).toEqual([])
  expect(await take()).toBeNull()
})

test('it goes a few minutes after the typing stops', async () => {
  warmUp(user, picks(), 'agent')
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(calls.destroyed).toEqual([`s${made}`])
  expect(await take()).toBeNull()
})

test('and after half an hour in any case', async () => {
  for (let i = 0; i < 15; i++) {
    warmUp(user, picks(), 'agent')
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
  }
  expect(calls.start).toHaveBeenCalledOnce()
  expect(calls.destroyed).toHaveLength(1)
})

test('other picks replace it, and a task with other picks doesn’t get it', async () => {
  warmUp(user, picks(), 'agent')
  await settle()
  const first = `s${made}`
  expect(await take({ size: 'large' })).toBeNull()
  expect(await take({ repos: [{ fullName: 'org/app', baseBranch: 'dev' }] })).toBeNull()
  expect(await take({ environment: { ...picks().environment, updatedAt: new Date(1) } })).toBeNull()
  warmUp(user, picks({ size: 'large' }), 'agent')
  await settle()
  expect(calls.destroyed).toEqual([first])
  expect(await take({ size: 'large' })).toMatchObject({ id: `s${made}` })
})

test('a task sent early waits for it, and shows how far it is', async () => {
  let go = () => {}
  calls.start.mockImplementation(async (_user: string, { onId }: { onId: (id: string) => void }) => {
    onId('early')
    await new Promise<void>((resolve) => (go = resolve))
    return { id: 'early' }
  })
  warmUp(user, picks(), 'agent')
  const taking = take()
  await settle()
  // Room is needed elsewhere: not this one, a task has it.
  expect(await releaseSpares(user, 'key')).toBe(false)
  go()
  expect(await taking).toMatchObject({ id: 'early' })
  expect(phases).toEqual(['Starting sandbox', 'Connecting to the sandbox', 'Cloning org/app'])
})

test('given up while it’s still being made, it’s destroyed once it’s there', async () => {
  let go = () => {}
  calls.start.mockImplementation(async (_user: string, { onId }: { onId: (id: string) => void }) => {
    onId('late')
    await new Promise<void>((resolve) => (go = resolve))
    return { id: 'late' }
  })
  warmUp(user, picks(), 'agent')
  expect(await releaseSpares(user, 'key')).toBe(true)
  calls.destroyed = []
  go()
  await settle()
  expect(calls.destroyed).toEqual(['late'])
  expect(scripts.run).not.toHaveBeenCalled()
})

test('one that fails leaves the task to start as usual, and isn’t tried again right away', async () => {
  calls.start.mockImplementation(async (_user: string, { onId }: { onId: (id: string) => void }) => {
    onId('bad')
    throw new Error('no room')
  })
  warmUp(user, picks(), 'agent')
  expect(await take()).toBeNull()
  await settle()
  expect(calls.destroyed).toContain('bad')
  expect(warmUp(user, picks(), 'agent')).toBe(false)
  await vi.advanceTimersByTimeAsync(11 * MINUTE)
  expect(warmUp(user, picks(), 'agent')).toBe(true)
  await settle()
})

test('only so many an hour, and only Linux', async () => {
  expect(warmUp(user, picks({ os: 'macos' }), 'agent')).toBe(false)
  const started = Array.from({ length: 12 }, (_, i) => warmUp(user, picks({ size: `size${i}` }), 'agent'))
  await settle()
  expect(started.filter(Boolean)).toHaveLength(10)
  await vi.advanceTimersByTimeAsync(61 * MINUTE)
  // Ending one twice does nothing: some were given up while they were made.
  expect(new Set(calls.destroyed).size).toBe(10)
  expect(warmUp(user, picks(), 'agent')).toBe(true)
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
})

test('clones made just now only get the task’s branch; older ones the latest commits, and their scripts again', async () => {
  warmUp(user, picks(), 'agent')
  await settle()
  await take({}, 'Add search')
  expect(repoCalls.branch).toHaveBeenCalledWith(user, { id: `s${made}` }, 'Add search')
  expect(repoCalls.prepare).not.toHaveBeenCalled()

  repoCalls.branch.mockClear()
  repoCalls.prepare.mockImplementation(async (_user, _id, _repos, { keep }: { keep: (change: string) => void }) => keep('newer'))
  warmUp(user, picks(), 'agent')
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  await take({}, 'Add search')
  expect(repoCalls.prepare.mock.calls[0]![3]).toMatchObject({ firstMessage: 'Add search' })
  expect(scripts.forget).toHaveBeenCalledOnce()
  expect(repoCalls.branch).not.toHaveBeenCalled()

  // Nothing is changed under scripts that still run.
  repoCalls.prepare.mockClear()
  scripts.busy = true
  warmUp(user, picks(), 'agent')
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  await take()
  expect(repoCalls.prepare).not.toHaveBeenCalled()
})
