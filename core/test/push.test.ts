import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const db = vi.hoisted(() => ({
  chat: null as unknown,
  provider: 'claude-code',
  removed: [] as string[],
}))
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    taskChat: { findUnique: async () => db.chat },
    providerCredential: { findUnique: async () => (db.provider ? { provider: db.provider } : null) },
    pushDevice: { deleteMany: async ({ where }: { where: { token: { in: string[] } } }) => void db.removed.push(...where.token.in) },
  },
}))

const { notifyRunEnded } = await import('../src/services/push-service.ts')
const { listAgents } = await import('../src/agents/registry.ts')

const chat = (tokens: string[], over: object = {}) => ({
  number: 0,
  title: 'Add Apple Pay',
  agentCredentialId: null,
  task: { title: 'Add Apple Pay to checkout', agentCredentialId: 'key', user: { pushDevices: tokens.map((token) => ({ token })) } },
  ...over,
})
const ended = (status: 'DONE' | 'FAILED', run: object | null) => ({ taskId: 't1', chatId: 'c1', status, run })

let sent: { to: string; title: string; body: string; data: unknown }[][] = []
let tickets: object[] = []
beforeEach(() => {
  sent = []
  tickets = []
  db.removed = []
  db.provider = listAgents()[0]!.id
  db.chat = chat(['A', 'B'])
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    return Response.json({ data: tickets })
  })
})
afterEach(() => vi.unstubAllGlobals())

test('says which agent finished and in which thread, on each phone', async () => {
  await notifyRunEnded(ended('DONE', { status: 'done' }))
  expect(sent[0]!.map((message) => message.to)).toEqual(['A', 'B'])
  expect(sent[0]![0]).toMatchObject({
    title: `${listAgents()[0]!.name} finished`,
    body: 'Add Apple Pay to checkout',
    data: { taskId: 't1', chatId: 'c1' },
  })
})

test('names a later tab too', async () => {
  db.chat = chat(['A'], { number: 1, title: 'Write the tests' })
  await notifyRunEnded(ended('DONE', { status: 'done' }))
  expect(sent[0]![0]!.body).toBe('Add Apple Pay to checkout · Write the tests')
})

test('says when it couldn’t finish, also before the agent started', async () => {
  db.provider = ''
  await notifyRunEnded(ended('FAILED', null))
  expect(sent[0]![0]!.title).toBe('Your agent couldn’t finish')
})

test('says nothing when they stopped it, or have no phone', async () => {
  await notifyRunEnded(ended('DONE', { status: 'stopped' }))
  await notifyRunEnded(ended('DONE', null))
  db.chat = chat([])
  await notifyRunEnded(ended('DONE', { status: 'done' }))
  expect(sent).toEqual([])
})

test('forgets a phone that no longer takes them', async () => {
  tickets = [{ status: 'ok' }, { status: 'error', details: { error: 'DeviceNotRegistered' } }]
  await notifyRunEnded(ended('DONE', { status: 'done' }))
  expect(db.removed).toEqual(['B'])
})
