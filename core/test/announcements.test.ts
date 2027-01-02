import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeEach, expect, test, vi } from 'vitest'

const db = vi.hoisted(() => ({ upserts: [] as { where: unknown; create: Record<string, unknown>; update: Record<string, unknown> }[] }))
vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    req.user = { id: 'u1' }
    next()
  },
}))
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    announcementView: {
      upsert: async (args: (typeof db.upserts)[number]) => void db.upserts.push(args),
      findMany: async ({ where }: { where: { userId: string } }) => [{ announcementId: 'ios-app', views: 1, of: where.userId }],
    },
  },
}))

const { announcementsRouter } = await import('../src/routes/announcements.ts')
const { errorHandler } = await import('../src/middleware/error.ts')
const server = express().use('/announcements', announcementsRouter).use(errorHandler).listen(0)
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/announcements`
afterAll(() => void server.close())
beforeEach(() => void (db.upserts = []))

const post = async (path: string) => (await fetch(`${url}/${path}`, { method: 'POST' })).status

test('gives back only their own', async () => {
  expect(await (await fetch(`${url}/state`)).json()).toEqual({ data: [{ announcementId: 'ios-app', views: 1, of: 'u1' }] })
})

test('counts a view, and keeps when it was pressed or closed without counting another', async () => {
  expect(await post('ios-app/seen')).toBe(204)
  expect(await post('ios-app/clicked')).toBe(204)
  expect(await post('ios-app/dismissed')).toBe(204)
  const [seen, clicked, dismissed] = db.upserts
  expect(seen).toMatchObject({ where: { userId_announcementId: { userId: 'u1', announcementId: 'ios-app' } }, create: { views: 1 } })
  expect(seen!.update).toEqual({ views: { increment: 1 }, lastSeenAt: expect.any(Date) })
  expect(clicked!.update).toEqual({ clickedAt: expect.any(Date), lastSeenAt: expect.any(Date) })
  expect(dismissed!.update).toEqual({ dismissedAt: expect.any(Date), lastSeenAt: expect.any(Date) })
})

test('refuses anything else', async () => {
  expect(await post('ios-app/liked')).toBe(400)
  expect(await post('Not%20an%20id/seen')).toBe(400)
  expect(db.upserts).toEqual([])
})
