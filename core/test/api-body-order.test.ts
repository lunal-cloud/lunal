import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { NextFunction, Request, Response } from 'express'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

// The real app, with the `x-user` header standing in for a Clerk session and small limits.
vi.mock('@clerk/express', async (original) => ({
  ...(await original<typeof import('@clerk/express')>()),
  clerkMiddleware: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  getAuth: (req: Request) => ({ isAuthenticated: Boolean(req.get('x-user')), userId: req.get('x-user') ?? null }),
}))
vi.mock('../src/config/env.js', async (original) => ({ ...(await original<typeof import('../src/config/env.ts')>()), clerkEnabled: true }))
vi.mock('../src/middleware/rate-limit.js', async (original) => {
  const real = await original<typeof import('../src/middleware/rate-limit.ts')>()
  const limits = { address: 1_000, reads: 2, writes: 2, signedOut: 2 }
  return { ...real, limitByAddress: () => real.limitByAddress(limits), limitByAccount: () => real.limitByAccount(limits) }
})

let server: Server
let url: string
beforeAll(async () => {
  const { app } = await import('../src/app.ts')
  await new Promise<void>((ready) => (server = app.listen(0, '127.0.0.1', ready)))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tasks`
})
afterAll(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())))

const sendBroken = async (user?: string) =>
  (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(user && { 'x-user': user }) }, body: '{"broken' })).status

test.each([['signed out', undefined], ['signed in', 'ana']])('malformed JSON counts toward the limit, and past it is never parsed (%s)', async (_who, user) => {
  expect(await sendBroken(user)).toBe(400)
  expect(await sendBroken(user)).toBe(400)
  expect(await sendBroken(user)).toBe(429)
})
