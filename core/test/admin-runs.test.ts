import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeEach, expect, test, vi } from 'vitest'

const adminKey = 'k'.repeat(40)
process.env.ADMIN_API_KEY = adminKey

const db = vi.hoisted(() => ({
  taskMessage: { findMany: vi.fn(), count: vi.fn() },
  providerCredential: { findMany: vi.fn() },
}))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: db }))

const { adminRoutes } = await import('../src/admin/index.ts')

const server: Server = express().use('/admin/v1', adminRoutes).listen(0)
afterAll(() => void server.close())

const getRuns = async (query = '') => {
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}/admin/v1/runs${query}`, {
    headers: { Authorization: `Bearer ${adminKey}` },
  })
  expect(res.status).toBe(200)
  return res.json()
}

beforeEach(() => {
  vi.resetAllMocks()
  db.taskMessage.findMany.mockResolvedValue([])
  db.taskMessage.count.mockResolvedValue(0)
  db.providerCredential.findMany.mockResolvedValue([])
})

/** Runs by these keys: the chat's own, or the task's when the chat has none. */
const ranWith = (ids: string[]) => [
  { chat: { agentCredentialId: { in: ids } } },
  { chat: { agentCredentialId: null }, task: { agentCredentialId: { in: ids } } },
]

test('runs are filtered by agent, in the list and the total alike', async () => {
  db.providerCredential.findMany.mockResolvedValueOnce([{ id: 'key-1' }, { id: 'key-2' }])
  await getRuns('?agent=codex&status=failed&cursor=run-9&limit=5')

  expect(db.providerCredential.findMany).toHaveBeenNthCalledWith(1, { where: { kind: 'AGENT', provider: 'codex' }, select: { id: true } })
  const where = { role: 'AGENT', status: 'FAILED', OR: ranWith(['key-1', 'key-2']) }
  expect(db.taskMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, cursor: { id: 'run-9' }, skip: 1, take: 6 }))
  expect(db.taskMessage.count).toHaveBeenCalledWith({ where })
})

test('an agent nobody has connected matches no runs', async () => {
  expect(await getRuns('?agent=nope')).toEqual({ runs: [], total: 0, nextCursor: null })
  expect(db.taskMessage.count).toHaveBeenCalledWith({ where: { role: 'AGENT', OR: ranWith([]) } })
})

test.each(['', '?agent=', '?agent=%20'])('without an agent every run is listed (%j)', async (query) => {
  await getRuns(query)
  expect(db.taskMessage.count).toHaveBeenCalledWith({ where: { role: 'AGENT' } })
})
