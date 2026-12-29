import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/*
 * Cleanup against a fake database and provider: edits made while a snapshot is
 * taken, or activity since the sweep began, must keep the sandbox alive; one
 * bad provider must not stop the sweep.
 */

const OLD = new Date('2026-01-01T00:00:00Z')
const NEW = new Date('2026-01-01T00:05:00Z')

const db = vi.hoisted(() => ({
  rows: [] as any[],
  tasks: [] as any[],
  busy: new Set<string>(),
  paused: [] as string[],
  destroyed: [] as string[],
  snapshots: 0,
  discarded: [] as string[],
  bumpOnSnapshot: false,
  bumpOnFind: false,
  startTaskOnFind: false,
}))

vi.mock('../src/lib/prisma.js', () => ({
  Prisma: { DbNull: Symbol('DbNull') },
  prisma: {
    sandbox: {
      findMany: async ({ where }: any) =>
        db.rows
          .filter((row) => {
            if (where.pauseWhenIdle !== undefined && row.pauseWhenIdle !== where.pauseWhenIdle) return false
            const statuses = where.status?.in ?? (Array.isArray(where.status) ? where.status : where.status ? [where.status] : null)
            if (statuses && !statuses.includes(row.status)) return false
            if (
              where.OR &&
              !where.OR.some(
                (part: any) =>
                  (part.pauseWhenIdle === undefined || row.pauseWhenIdle === part.pauseWhenIdle) &&
                  (part.status === undefined || row.status === part.status),
              )
            )
              return false
            if (where.tasks?.none && db.tasks.some((task) => task.sandboxId === row.id && task.status === where.tasks.none.status))
              return false
            if (where.tasks?.some && !db.tasks.some((task) => task.sandboxId === row.id)) return false
            return true
          })
          .map((row) => ({ ...row })),
      findUnique: async ({ where }: any) => {
        const row = db.rows.find((row) => row.id === where.id)
        if (!row) return null
        if (db.bumpOnFind && row.id === db.rows[0]!.id) {
          db.bumpOnFind = false
          row.lastActiveAt = NEW
        }
        if (db.startTaskOnFind && row.id === db.rows[0]!.id) {
          db.startTaskOnFind = false
          db.tasks.push({ id: 't2', sandboxId: row.id, status: 'RUNNING' })
        }
        return { ...row }
      },
      update: async ({ where, data }: any) => {
        const row = db.rows.find((row) => row.id === where.id)
        if (row) Object.assign(row, data)
        return row
      },
      updateMany: async ({ where, data }: any) => claim(where, data),
    },
    task: {
      findFirst: async ({ where }: any) => db.tasks.find((task) => task.sandboxId === where.sandboxId) ?? null,
      count: async ({ where }: any) => db.tasks.filter((task) => task.sandboxId === where.sandboxId && task.status === where.status).length,
      update: async () => ({}),
    },
    $transaction: async (fn: any) =>
      fn({
        sandbox: { updateMany: (args: any) => claim(args.where, args.data) },
        task: { update: async () => ({}) },
      }),
  },
}))

const claim = (where: any, data: any) => {
  const row = db.rows.find((row) => row.id === where.id)
  if (
    !row ||
    (where.lastActiveAt && row.lastActiveAt.getTime() !== where.lastActiveAt.getTime()) ||
    (where.status?.in && !where.status.in.includes(row.status)) ||
    (where.status && !where.status.in && ![...(Array.isArray(where.status) ? where.status : [where.status])].includes(row.status)) ||
    db.tasks.some((task) => task.sandboxId === row.id && task.status === 'RUNNING')
  )
    return { count: 0 }
  Object.assign(row, data)
  return { count: 1 }
}

vi.mock('../src/services/credential-service.js', () => ({
  requireProvider: (provider: string) => {
    if (provider === 'removed') throw new Error('Provider removed.')
    return { pause: vi.fn() }
  },
}))
vi.mock('../src/services/sandbox-service.js', () => ({
  ACTIVE_STATUSES: ['STARTING', 'RUNNING', 'STOPPED'],
  SETTING_LIMITS: { sandboxIdleMinutes: { min: 1, max: 60 }, sandboxDeleteDays: { min: 1, max: 90 } },
  isSandboxBusy: (id: string) => db.busy.has(id),
  pauseOnProvider: async (_userId: string, sandbox: any) => void db.paused.push(sandbox.id),
  destroyOnProvider: async (_userId: string, sandbox: any) => void db.destroyed.push(sandbox.id),
}))
vi.mock('../src/services/snapshot-service.js', () => ({
  snapshotsEnabled: true,
  snapshotSandbox: async () => {
    db.snapshots++
    if (db.bumpOnSnapshot) db.rows[0]!.lastActiveAt = NEW
    return 'snap'
  },
  pruneSnapshots: async () => {},
  discardSnapshot: async (_userId: string, _taskId: string, snapshotId: string) => void db.discarded.push(snapshotId),
}))
vi.mock('../src/services/terminal-resume.js', () => ({ captureTerminals: async () => null }))

const row = (id: string, provider = 'fake', overrides: Record<string, unknown> = {}) => ({
  id,
  userId: 'u1',
  credentialId: 'k1',
  provider,
  externalId: id,
  status: 'RUNNING',
  pauseWhenIdle: false,
  repoPath: '/home/user',
  lastActiveAt: OLD,
  user: { sandboxIdleMinutes: 15, sandboxDeleteDays: 7 },
  ...overrides,
})

beforeEach(() => {
  db.rows = []
  db.tasks = []
  db.busy.clear()
  db.paused = []
  db.destroyed = []
  db.snapshots = 0
  db.discarded = []
  db.bumpOnSnapshot = false
  db.bumpOnFind = false
  db.startTaskOnFind = false
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('idle sandbox cleanup', () => {
  test('does not pause a sandbox used since the sweep started', async () => {
    db.rows = [row('s1'), row('s2')]
    db.tasks = [
      { id: 't1', sandboxId: 's1', status: 'IDLE' },
      { id: 't2', sandboxId: 's2', status: 'IDLE' },
    ]
    db.bumpOnFind = true // an edit lands between the candidate query and the re-check
    const { retireIdleSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await retireIdleSandboxes()
    expect(db.paused).toEqual(['s2'])
  })

  test('does not pause a sandbox with a running task', async () => {
    db.rows = [row('s1'), row('s2')]
    db.tasks = [
      { id: 't1', sandboxId: 's1', status: 'RUNNING' },
      { id: 't2', sandboxId: 's2', status: 'IDLE' },
    ]
    const { retireIdleSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await retireIdleSandboxes()
    expect(db.paused).toEqual(['s2'])
  })

  test('does not pause a sandbox whose task started mid-sweep', async () => {
    db.rows = [row('s1'), row('s2')]
    db.tasks = [
      { id: 't1', sandboxId: 's1', status: 'IDLE' },
      { id: 't2', sandboxId: 's2', status: 'IDLE' },
    ]
    db.startTaskOnFind = true
    const { retireIdleSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await retireIdleSandboxes()
    expect(db.paused).toEqual(['s2'])
  })

  test('a removed provider does not stop the sweep', async () => {
    db.rows = [row('s1', 'removed'), row('s2')]
    db.tasks = [
      { id: 't1', sandboxId: 's1', status: 'IDLE' },
      { id: 't2', sandboxId: 's2', status: 'IDLE' },
    ]
    const { retireIdleSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await retireIdleSandboxes()
    expect(db.paused).toEqual(['s2'])
  })

  test('an edit during its snapshot keeps the sandbox', async () => {
    db.rows = [row('s1', 'fake', { status: 'STOPPED' })]
    db.tasks = [{ id: 't1', sandboxId: 's1', status: 'IDLE' }]
    db.bumpOnSnapshot = true
    const { deleteStaleSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await deleteStaleSandboxes()
    expect(db.snapshots).toBe(1)
    expect(db.destroyed).toEqual([])
    expect(db.discarded).toEqual(['snap']) // snapshot nobody recorded is removed
    expect(db.rows[0]!.status).toBe('RUNNING') // resumed by snapshot, paused next sweep
  })

  test('an untouched idle sandbox is still saved and deleted', async () => {
    db.rows = [row('s1', 'fake', { status: 'STOPPED' })]
    db.tasks = [{ id: 't1', sandboxId: 's1', status: 'IDLE' }]
    const { deleteStaleSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await deleteStaleSandboxes()
    expect(db.snapshots).toBe(1)
    expect(db.destroyed).toEqual(['s1'])
    expect(db.rows[0]!.status).toBe('TERMINATED')
  })

  test('saves a busy sandbox before its lifetime ends even with no agent running', async () => {
    // A fixed-lifetime sandbox used in the editor or terminal (recent lastActiveAt), no agent task.
    db.rows = [row('s1', 'fake', { expiresAt: new Date(Date.now() + 60_000), lastActiveAt: new Date(Date.now() - 60_000) })]
    db.tasks = [{ id: 't1', sandboxId: 's1', status: 'IDLE' }]
    const { saveExpiringSandboxes } = await import('../src/services/sandbox-cleanup.ts')
    await saveExpiringSandboxes()
    expect(db.snapshots).toBe(1) // saved before expiry
    expect(db.destroyed).toEqual([]) // left running
  })
})
