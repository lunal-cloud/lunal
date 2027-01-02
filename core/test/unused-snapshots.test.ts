import { beforeEach, expect, test, vi } from 'vitest'
import { ProviderError } from '../src/sandbox/types.js'

/* Snapshots nothing uses any more, against a provider that keeps one while a sandbox from it exists. */

interface Unused {
  id: string
  credentialId: string
  externalId: string
  createdAt: Date
  tryAt: Date
}
const key = (id: string, provider = 'fake') => ({ id, userId: 'u', kind: 'SANDBOX', provider, status: 'VALID', label: id })
const db = {
  keys: [] as ReturnType<typeof key>[],
  saved: [] as { environmentId: string; credentialId: string; externalId: string | null }[],
  unused: [] as Unused[],
  sandboxes: [] as {
    id: string
    userId: string
    credentialId: string
    provider: string
    externalId: string
    status: string
    purpose: string | null
  }[],
  environments: [] as string[],
}
/** What happened on the provider and to the rows, in order. */
let log: string[] = []
/** Sandboxes from a snapshot still there on the provider, and how long one takes to end once destroyed. */
const inUse = new Map<string, string>()
let endsAfterMs = 0
const refusal = { error: () => new ProviderError('unknown', 'snapshot is still in use by 1 active session', 'fake') as Error }
const deleteSnapshot = vi.fn(async (_credentials: object, id: string) => {
  if (inUse.has(id)) throw refusal.error()
  log.push(`deleted ${id}`)
})
/** A provider that never answers. */
const hang = vi.fn(() => new Promise<void>(() => {}))
const destroy = async (_credentials: object, externalId: string) => {
  log.push(`destroyed ${externalId}`)
  for (const [snapshot, sandbox] of inUse) if (sandbox === externalId) setTimeout(() => inUse.delete(snapshot), endsAfterMs)
}

/** Enough of Prisma's `where`: equality, in, lte, not, and a relation to the key. */
const matches = (row: object, where: object): boolean =>
  Object.entries(where).every(([name, want]) => {
    const has = (row as Record<string, unknown>)[name]
    if (name === 'credential')
      return matches(
        db.keys.find((key) => key.id === (row as Unused).credentialId)!,
        want as object,
      )
    if (name === 'environment') return true
    if (want instanceof Date) return (has as Date).getTime() === want.getTime()
    if (want === null || typeof want !== 'object') return has === want
    if ('in' in want) return (want.in as unknown[]).includes(has)
    if ('lte' in want) return (has as Date) <= (want.lte as Date)
    return has !== (want as { not: unknown }).not
  })
let ids = 0
vi.mock('../src/lib/prisma.js', () => {
  const prisma = {
    $transaction: (work: (tx: object) => unknown) => work(prisma),
    user: { findUnique: async () => ({ clerkId: 'clerk', blocked: false }), update: async () => {} },
    environment: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        db.environments.includes(where.id) ? { id: where.id, snapshots: [] } : null,
      delete: async ({ where }: { where: { id: string } }) => {
        db.environments = db.environments.filter((id) => id !== where.id)
        log.push(`environment ${where.id} gone`)
      },
    },
    providerCredential: {
      findFirst: async ({ where }: { where: { id: string } }) => db.keys.find((key) => key.id === where.id) ?? null,
      // For the sweep, one for each provider with some due.
      findMany: async ({ where, distinct }: { where: { status?: string; unusedSnapshots?: { some: object } }; distinct?: string[] }) => {
        const keys = db.keys.filter(
          (key) =>
            (!where.status || key.status === where.status) &&
            (!where.unusedSnapshots || db.unused.some((row) => row.credentialId === key.id && matches(row, where.unusedSnapshots!.some))),
        )
        return keys
          .filter((key, i) => !distinct || keys.findIndex((other) => other.provider === key.provider) === i)
          .map((key) => ({ ...key }))
      },
      delete: async ({ where }: { where: { id: string } }) => {
        db.keys = db.keys.filter((key) => key.id !== where.id)
        db.unused = db.unused.filter((row) => row.credentialId !== where.id)
        log.push(`key ${where.id} gone`)
      },
    },
    sandbox: { findMany: async ({ where }: { where: object }) => db.sandboxes.filter((row) => matches(row, where)) },
    environmentSnapshot: {
      count: async ({ where }: { where: object }) => db.saved.filter((row) => matches(row, where)).length,
      updateManyAndReturn: async ({ where }: { where: object }) => db.saved.filter((row) => matches(row, where)),
      deleteMany: async ({ where }: { where: object }) => {
        db.saved = db.saved.filter((row) => !matches(row, where))
      },
    },
    unusedSnapshot: {
      createMany: async ({ data, skipDuplicates }: { data: Pick<Unused, 'credentialId' | 'externalId'>[]; skipDuplicates?: boolean }) => {
        for (const row of data) {
          if (db.unused.some((other) => other.credentialId === row.credentialId && other.externalId === row.externalId)) {
            if (skipDuplicates) continue
            throw new Error('Unique constraint failed')
          }
          db.unused.push({ id: `unused${ids++}`, createdAt: new Date(), tryAt: new Date(), ...row })
        }
      },
      findMany: async ({ where, orderBy, take }: { where: object; orderBy?: { tryAt: 'asc' }; take?: number }) =>
        db.unused
          .filter((row) => matches(row, where))
          .sort((a, b) => (orderBy ? a.tryAt.getTime() - b.tryAt.getTime() : 0))
          .slice(0, take)
          .map((row) => ({ ...row, credential: { ...db.keys.find((key) => key.id === row.credentialId)! } })),
      updateMany: async ({ where, data }: { where: object; data: object }) => {
        const found = db.unused.filter((row) => matches(row, where))
        for (const row of found) Object.assign(row, data)
        return { count: found.length }
      },
      deleteMany: async ({ where }: { where: object }) => {
        db.unused = db.unused.filter((row) => !matches(row, where))
      },
    },
  }
  return { prisma }
})
vi.mock('../src/lib/crypto.js', async (original) => ({
  ...(await original<typeof import('../src/lib/crypto.js')>()),
  decrypt: () => '{}',
}))
vi.mock('../src/sandbox/registry.js', () => ({
  getProvider: (id: string) =>
    id === 'fake'
      ? { info: { id, name: 'Fake' }, deleteSnapshot, destroy }
      : id === 'hung'
        ? { info: { id, name: 'Hung' }, deleteSnapshot: hang, destroy }
        : undefined,
}))
vi.mock('../src/lib/clerk.js', () => ({ clerk: { users: { deleteUser: async () => void log.push('sign-in gone') } } }))
vi.mock('../src/services/github-service.js', () => ({ BRANCH_PATTERN: /./, disconnectGitHub: async () => {} }))
vi.mock('../src/services/slack-install-service.js', () => ({ deleteUserWithSlackCleanup: async () => void log.push('account gone') }))

const { deleteUserCompletely } = await import('../src/services/account-service.js')
const { deleteCredential } = await import('../src/services/credential-service.js')
const { deleteEnvironment } = await import('../src/services/environment-service.js')
const { sweepUnusedSnapshots } = await import('../src/services/unused-snapshots.js')

const MINUTE = 60_000
const unused = (externalId: string, over: Partial<Unused> = {}): Unused => ({
  id: externalId,
  credentialId: 'key',
  externalId,
  createdAt: new Date(),
  tryAt: new Date(),
  ...over,
})
const sandbox = (id: string, purpose: string | null = null) => ({
  id,
  userId: 'u',
  credentialId: 'key',
  provider: 'fake',
  externalId: `vm-${id}`,
  status: 'STOPPED',
  purpose,
})
/** Deletes the key, destroying its sandboxes unless told not to, with the clock run on until it's done. */
const removeKey = async (destroySandboxes = true) => {
  const startedAt = Date.now()
  const destroySandbox = async (_user: string, id: string) => {
    await destroy({}, `vm-${id}`)
    db.sandboxes.find((row) => row.id === id)!.status = 'TERMINATED'
  }
  const done = deleteCredential('u', 'key', destroySandbox, { destroySandboxes }).then(() => Date.now() - startedAt)
  done.catch(() => {})
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  return done
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  Object.assign(db, { keys: [key('key')], saved: [], unused: [], sandboxes: [], environments: [] })
  log = []
  inUse.clear()
  endsAfterMs = 0
  refusal.error = () => new ProviderError('unknown', 'snapshot is still in use by 1 active session', 'fake')
  deleteSnapshot.mockClear()
  hang.mockClear()
  return () => vi.useRealTimers()
})

test('one that’s refused is tried less and less often, and forgotten once it’s deleted', async () => {
  db.unused = [unused('old')]
  inUse.set('old', 'vm')
  const sweepFor = async (minutes: number) => {
    deleteSnapshot.mockClear()
    for (let i = 0; i < minutes; i++) {
      await sweepUnusedSnapshots()
      await vi.advanceTimersByTimeAsync(MINUTE)
    }
    return deleteSnapshot.mock.calls.length
  }
  expect(await sweepFor(60)).toBeLessThan(10)
  await sweepFor(24 * 60)
  // Every six hours from then on.
  expect(await sweepFor(24 * 60)).toBe(4)
  expect(db.unused).toHaveLength(1)
  inUse.clear()
  expect(await sweepFor(6 * 60)).toBe(1)
  expect(db.unused).toEqual([])
})

test('a sweep takes the longest due first, so ones that stay refused don’t hold up the rest', async () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE)
  db.unused = Array.from({ length: 60 }, (_, i) => unused(`stuck${i}`, { tryAt: ago(100 - i) }))
  for (const { externalId } of db.unused) inUse.set(externalId, 'vm')
  db.unused.unshift(unused('free', { tryAt: ago(1) }))
  await sweepUnusedSnapshots()
  expect(deleteSnapshot).toHaveBeenCalledTimes(50)
  expect(log).toEqual([])
  await sweepUnusedSnapshots()
  expect(log).toEqual(['deleted free'])
})

test('one whose provider never answers is given up for now', async () => {
  db.unused = [unused('hangs'), unused('fine', { tryAt: new Date(Date.now() + 1) })]
  vi.setSystemTime(Date.now() + 1)
  deleteSnapshot.mockImplementationOnce(() => new Promise(() => {}))
  const sweep = sweepUnusedSnapshots()
  await vi.advanceTimersByTimeAsync(MINUTE)
  await sweep
  expect(db.unused.map((row) => row.externalId)).toEqual(['hangs'])
})

test('a rejected key isn’t tried until it’s replaced; a provider that’s gone only now and then', async () => {
  db.keys = [{ ...key('key'), status: 'INVALID' }, key('other', 'gone')]
  db.unused = [unused('a'), unused('b', { credentialId: 'other' })]
  await sweepUnusedSnapshots()
  expect(deleteSnapshot).not.toHaveBeenCalled()
  expect(db.unused.map((row) => row.tryAt.getTime() - Date.now())).toEqual([0, MINUTE])
  db.keys[0]!.status = 'VALID'
  await sweepUnusedSnapshots()
  expect(log).toEqual(['deleted a'])
})

test('deleting an environment keeps note of the ones that can’t go yet', async () => {
  db.environments = ['env', 'other']
  db.saved = [
    { environmentId: 'env', credentialId: 'key', externalId: 'busy' },
    { environmentId: 'env', credentialId: 'key', externalId: 'free' },
    { environmentId: 'env', credentialId: 'key', externalId: null },
    { environmentId: 'other', credentialId: 'key', externalId: 'current' },
  ]
  // Noted before, by a sandbox that couldn't start from it.
  db.unused = [unused('busy')]
  inUse.set('busy', 'vm')
  await deleteEnvironment('u', 'env')
  expect(log).toEqual(['environment env gone', 'deleted free'])
  expect(db.unused).toMatchObject([{ externalId: 'busy', credentialId: 'key' }])
  expect(db.saved).toMatchObject([{ externalId: 'current' }])
})

test('deleting a key waits for its sandboxes to end, then deletes every snapshot, noted ones too', async () => {
  db.sandboxes = [sandbox('s')]
  db.saved = [{ environmentId: 'env', credentialId: 'key', externalId: 'current' }]
  db.unused = [unused('old')]
  inUse.set('current', 'vm-s').set('old', 'vm-s')
  endsAfterMs = 5_000
  await removeKey()
  expect(log).toEqual(['destroyed vm-s', 'deleted old', 'deleted current', 'key key gone'])
})

test('a sandbox started while a key is being deleted is destroyed too', async () => {
  db.sandboxes = [sandbox('s')]
  db.unused = [unused('old')]
  inUse.set('old', 'vm-s')
  endsAfterMs = 5_000
  setTimeout(() => db.sandboxes.push(sandbox('late')), 3_000)
  await removeKey()
  expect(log).toEqual(['destroyed vm-s', 'deleted old', 'destroyed vm-late', 'key key gone'])
})

test('a task started while a key is being deleted without asking is left alone, and the key kept', async () => {
  db.sandboxes = [sandbox('spare', 'spare')]
  db.unused = [unused('old')]
  inUse.set('old', 'vm-spare')
  endsAfterMs = 5_000
  setTimeout(() => db.sandboxes.push(sandbox('task'), sandbox('late', 'spare')), 3_000)
  await expect(removeKey(false)).rejects.toMatchObject({ code: 'credential_in_use' })
  expect(log).toEqual(['destroyed vm-spare', 'deleted old'])
  expect(db.keys).toHaveLength(1)

  // Lunal's own needs no asking, then or later.
  log = []
  db.sandboxes = [sandbox('spare', 'spare')]
  db.unused = [unused('old')]
  inUse.set('old', 'vm-spare')
  setTimeout(() => db.sandboxes.push(sandbox('late', 'spare')), 3_000)
  await removeKey(false)
  expect(log).toEqual(['destroyed vm-spare', 'deleted old', 'destroyed vm-late', 'key key gone'])
})

test('a provider that never answers holds up only itself, and not for long', async () => {
  db.keys = [key('slow', 'hung'), key('slow2', 'hung'), key('key')]
  const ago = new Date(Date.now() - MINUTE)
  db.unused = Array.from({ length: 60 }, (_, i) => unused(`hangs${i}`, { credentialId: i % 2 ? 'slow' : 'slow2', tryAt: ago }))
  db.unused.push(unused('a'), unused('b'))
  const startedAt = Date.now()
  const sweep = sweepUnusedSnapshots().then(() => Date.now() - startedAt)
  await vi.advanceTimersByTimeAsync(0)
  expect(log).toEqual(['deleted a', 'deleted b'])
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(await sweep).toBeLessThanOrEqual(1.5 * MINUTE)
  // Those it didn't get to are still due, before the ones it tried.
  const tried = hang.mock.calls.length
  expect(tried).toBeLessThan(5)
  expect(db.unused.filter((row) => row.tryAt > ago)).toHaveLength(tried)
})

test('two servers sweeping at once delete a snapshot once', async () => {
  db.unused = [unused('old')]
  await Promise.all([sweepUnusedSnapshots(), sweepUnusedSnapshots()])
  expect(deleteSnapshot).toHaveBeenCalledOnce()
})

test('a key is still deleted when a snapshot can’t be: after a while, or at once when there’s no use waiting', async () => {
  db.sandboxes = [sandbox('s')]
  db.unused = [unused('old')]
  inUse.set('old', 'someone else’s')
  const took = await removeKey()
  expect(took).toBeGreaterThan(20_000)
  expect(took).toBeLessThan(MINUTE)
  expect(log).toEqual(['destroyed vm-s', 'key key gone'])

  // None of its sandboxes is ending: one try for each.
  log = []
  db.keys = [key('key')]
  db.unused = [unused('old'), unused('free')]
  deleteSnapshot.mockClear()
  expect(await removeKey()).toBe(0)
  expect(deleteSnapshot).toHaveBeenCalledTimes(2)
  expect(log).toEqual(['deleted free', 'key key gone'])

  log = []
  db.keys = [key('key')]
  db.sandboxes = [sandbox('s')]
  db.unused = [unused('old')]
  refusal.error = () => new ProviderError('auth', 'bad key', 'fake')
  expect(await removeKey()).toBe(0)
  db.keys = [key('key', 'gone')]
  db.sandboxes = [sandbox('s')]
  db.unused = [unused('old')]
  expect(await removeKey()).toBe(0)
  expect(log).toEqual(['destroyed vm-s', 'key key gone', 'destroyed vm-s', 'key key gone'])
})

test('deleting an account destroys its sandboxes before their snapshots, and waits for them', async () => {
  db.sandboxes = [sandbox('s')]
  db.saved = [{ environmentId: 'env', credentialId: 'key', externalId: 'current' }]
  db.unused = [unused('old')]
  inUse.set('current', 'vm-s')
  endsAfterMs = 3_000
  const done = deleteUserCompletely('u')
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(await done).toEqual({ sandboxes: 1, snapshots: 1 })
  expect(log).toEqual(['destroyed vm-s', 'deleted old', 'deleted current', 'sign-in gone', 'account gone'])
})

test('deleting an account with no sandboxes asks a provider that’s briefly down again', async () => {
  db.saved = [{ environmentId: 'env', credentialId: 'key', externalId: 'current' }]
  deleteSnapshot.mockRejectedValueOnce(new ProviderError('unknown', 'down', 'fake'))
  const done = deleteUserCompletely('u')
  await vi.advanceTimersByTimeAsync(MINUTE)
  await done
  expect(log).toEqual(['deleted current', 'sign-in gone', 'account gone'])
})
