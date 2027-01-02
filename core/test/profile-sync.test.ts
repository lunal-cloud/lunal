import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, expect, test, vi } from 'vitest'

const clerk = vi.hoisted(() => ({ user: null as object | null, asked: [] as string[] }))
vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: { user?: object }, _res: unknown, next: () => void) => {
    req.user = { id: 'u1', clerkId: 'clerk_1', firstName: 'Old' }
    next()
  },
  requireBrowser: (_req: unknown, _res: unknown, next: () => void) => next(),
}))
vi.mock('../src/services/user-service.js', () => ({
  syncUserFromClerk: async (clerkId: string) => {
    clerk.asked.push(clerkId)
    return clerk.user
  },
}))

const { authRouter } = await import('../src/routes/auth.ts')
const { errorHandler } = await import('../src/middleware/error.ts')
const server = express().use('/auth', authRouter).use(errorHandler).listen(0)
afterAll(() => void server.close())
const sync = () => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/auth/me/sync`, { method: 'POST' })

test('gives back the profile as Clerk has it now, only ever their own', async () => {
  clerk.user = { id: 'u1', clerkId: 'clerk_1', firstName: 'New', email: 'new@example.com', selfHostOrderId: 'secret' }
  const response = await sync()
  expect(response.status).toBe(200)
  const { data } = (await response.json()) as { data: object }
  expect(data).toMatchObject({ id: 'u1', firstName: 'New', email: 'new@example.com' })
  expect(data).not.toHaveProperty('selfHostOrderId')
  expect(data).not.toHaveProperty('clerkId')
  expect(clerk.asked).toEqual(['clerk_1'])
})

test('an account that’s gone from Clerk is signed out', async () => {
  clerk.user = null
  expect((await sync()).status).toBe(401)
})
