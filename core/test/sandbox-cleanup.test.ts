import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  offered: true,
  online: undefined as undefined | (() => boolean),
  destroy: vi.fn(),
  refresh: vi.fn(async () => {}),
  now: undefined as undefined | object,
  claim: vi.fn(async () => ({ count: 1 })),
}))
const old = {
  id: 's1',
  userId: 'u1',
  credentialId: 'c1',
  provider: 'machine',
  status: 'STOPPED',
  repoPath: '/repo',
  lastActiveAt: new Date(0),
  user: { sandboxDeleteDays: 7, sandboxIdleMinutes: 10 },
}
const db = vi.hoisted(() => ({}) as Record<string, any>)
vi.mock('../src/lib/prisma.js', () => ({ prisma: db }))
vi.mock('../src/services/credential-service.js', () => ({
  requireProvider: () => {
    throw new Error('not offered')
  },
  getCredential: async () => ({}),
  revealCredentials: () => ({ machineId: 'm1' }),
}))
vi.mock('../src/sandbox/registry.js', () => ({ getProvider: () => (mocks.offered ? { online: mocks.online } : undefined) }))
vi.mock('../src/services/sandbox-service.js', () => ({
  ACTIVE_STATUSES: ['STARTING', 'RUNNING', 'STOPPED'],
  SETTING_LIMITS: { sandboxIdleMinutes: { min: 1 }, sandboxDeleteDays: { min: 1 } },
  destroyOnProvider: mocks.destroy,
  isSandboxBusy: () => false,
  pauseOnProvider: vi.fn(),
  refreshSandbox: mocks.refresh,
}))
vi.mock('../src/services/snapshot-service.js', () => ({ snapshotsEnabled: false, pruneSnapshots: vi.fn(), snapshotSandbox: vi.fn() }))
vi.mock('../src/services/terminal-resume.js', () => ({ captureTerminals: vi.fn() }))
const { deleteStaleSandboxes, markPausedSandboxes } = await import('../src/services/sandbox-cleanup.js')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.offered = true
  mocks.now = undefined
  mocks.destroy.mockResolvedValue(undefined)
  Object.assign(db, {
    sandbox: { findMany: async () => [old], findUnique: async () => ({ ...old, ...mocks.now }), updateMany: mocks.claim },
    task: { findFirst: async () => ({ id: 't1' }) },
    $transaction: (fn: (tx: unknown) => unknown) => fn(db),
  })
})

test('an unused sandbox on a machine that’s off is kept', async () => {
  mocks.online = () => false
  await deleteStaleSandboxes()
  expect(mocks.claim).not.toHaveBeenCalled()
  expect(mocks.destroy).not.toHaveBeenCalled()
})

test('one on a machine that’s on, or on any other provider, is deleted', async () => {
  mocks.online = () => true
  await deleteStaleSandboxes()
  mocks.online = undefined
  await deleteStaleSandboxes()
  expect(mocks.destroy).toHaveBeenCalledTimes(2)
})

test('one whose machine came back during the sweep is kept: its unused time started again', async () => {
  mocks.online = () => {
    mocks.now = { lastActiveAt: new Date() }
    return true
  }
  await deleteStaleSandboxes()
  expect(mocks.claim).not.toHaveBeenCalled()
  expect(mocks.destroy).not.toHaveBeenCalled()
})

test('one on a provider Lunal no longer offers is still deleted', async () => {
  mocks.offered = false
  await deleteStaleSandboxes()
  expect(mocks.destroy).toHaveBeenCalledTimes(1)
})

test('a machine that’s off isn’t asked about its sandboxes', async () => {
  mocks.online = () => false
  await markPausedSandboxes()
  expect(mocks.refresh).not.toHaveBeenCalled()
  mocks.online = () => true
  await markPausedSandboxes()
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})
