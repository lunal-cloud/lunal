import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { HttpError } from '../src/lib/http-error.ts'

/* Deleting an account, from here or from Clerk, takes everything it has with it. */

const mocks = vi.hoisted(() => ({
  user: null as null | { id: string; clerkId: string; blocked: boolean },
  order: [] as string[],
  destroy: vi.fn(async (_user: string, _sandbox: { id: string }) => {}),
  clerkDelete: vi.fn(async (_id: string) => {}),
}))
const did = (what: string) => async () => void mocks.order.push(what)
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: {
    user: {
      findUnique: async () => mocks.user && { ...mocks.user },
      update: async ({ data }: { data: { blocked: boolean } }) => void (mocks.user!.blocked = data.blocked),
    },
    sandbox: { findMany: async () => [{ id: 'one' }, { id: 'two' }] },
    environmentSnapshot: { count: async () => 1 },
    providerCredential: { findMany: async () => [{ id: 'key' }] },
  },
}))
vi.mock('../src/lib/clerk.ts', () => ({ clerk: { users: { deleteUser: mocks.clerkDelete } } }))
vi.mock('../src/lib/r2.ts', () => ({ r2Enabled: true, deletePrefix: (prefix: string) => did(prefix)() }))
vi.mock('../src/services/github-service.ts', () => ({ disconnectGitHub: did('github') }))
vi.mock('../src/services/sandbox-service.ts', () => ({
  ACTIVE_STATUSES: ['RUNNING'],
  destroyOnProvider: mocks.destroy,
}))
vi.mock('../src/services/unused-snapshots.ts', () => ({ deleteSnapshotsOfKey: did('snapshot') }))
vi.mock('../src/services/slack-install-service.ts', () => ({
  deleteUserWithSlackCleanup: async () => {
    mocks.order.push('rows')
    mocks.user = null
  },
}))
const { deleteUserCompletely } = await import('../src/services/account-service.ts')
const { deleteUserByClerkId } = await import('../src/services/user-service.ts')

const everything = ['github', 'one', 'snapshot', 'two', 'users/u/', 'backgrounds/u/', 'students/u/'].sort()
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  mocks.user = { id: 'u', clerkId: 'clerk', blocked: false }
  mocks.order.length = 0
  mocks.destroy.mockReset().mockImplementation(async (_user, { id }) => void mocks.order.push(id))
  // Clerk has already let go of it when it says so.
  mocks.clerkDelete.mockReset().mockRejectedValue({ status: 404 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('deleted in Clerk: its machines, grant and files go before its rows do', async () => {
  await deleteUserByClerkId('clerk')
  expect(mocks.order.at(-1)).toBe('rows')
  expect(mocks.order.slice(0, -1).sort()).toEqual(everything)
  // Said again later: there's nothing left to do.
  await deleteUserByClerkId('clerk')
  expect(mocks.order.filter((what) => what === 'rows')).toHaveLength(1)
})

test('Clerk saying so while it’s being deleted here joins that deletion', async () => {
  const destroyed = Promise.withResolvers<void>()
  mocks.destroy.mockImplementation(() => destroyed.promise)
  const here = deleteUserCompletely('u')
  const there = deleteUserByClerkId('clerk')
  await vi.advanceTimersByTimeAsync(0)
  destroyed.resolve()
  await Promise.all([here, there])
  expect(mocks.destroy).toHaveBeenCalledTimes(2)
  expect(mocks.order.filter((what) => what === 'rows')).toHaveLength(1)
})

test('a provider that’s briefly down is asked again; a key that no longer works isn’t', async () => {
  let down = 2
  mocks.destroy.mockImplementation(async (_user, { id }) => {
    if (id === 'one' && down-- > 0) throw new HttpError(502, 'provider_error', 'Down.')
    if (id === 'two') throw new HttpError(422, 'invalid_credentials', 'No.')
    mocks.order.push(id)
  })
  const done = deleteUserByClerkId('clerk')
  await vi.runAllTimersAsync()
  await done
  expect(mocks.destroy.mock.calls.map(([, sandbox]) => sandbox.id).sort()).toEqual(['one', 'one', 'one', 'two'])
  expect(mocks.order).toContain('one')
  expect(mocks.order.at(-1)).toBe('rows')
})

test('when Clerk can’t be told, the account stays theirs', async () => {
  mocks.clerkDelete.mockRejectedValue({ status: 500 })
  await expect(deleteUserCompletely('u')).rejects.toEqual({ status: 500 })
  expect(mocks.user).toMatchObject({ blocked: false })
  expect(mocks.order).not.toContain('rows')
})
