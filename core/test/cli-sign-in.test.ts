import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeEach, expect, test, vi } from 'vitest'

/* The sign-in from a terminal, over HTTP, with the two tables kept in memory. */

type Row = Record<string, unknown> & { id: string }
const db = vi.hoisted(() => ({ logins: [] as Row[], sessions: [] as Row[], users: [] as Row[] }))

vi.mock('../src/lib/prisma.js', () => {
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, want]) => {
      if (want === undefined) return true
      if (want && typeof want === 'object' && !(want instanceof Date)) {
        const { gt, lt } = want as { gt?: Date; lt?: Date }
        return (!gt || (row[key] as Date) > gt) && (!lt || (row[key] as Date) < lt)
      }
      return row[key] === want
    })
  let next = 0
  const table = (rows: () => Row[], set: (rows: Row[]) => void, defaults: () => object) => ({
    create: async ({ data }: { data: object }) => {
      const row = { id: `r${++next}`, ...defaults(), ...data }
      set([...rows(), row])
      return row
    },
    findFirst: async ({ where }: { where: object }) => rows().find((row) => matches(row, where as Row)) ?? null,
    findUnique: async ({ where }: { where: object }) => {
      const row = rows().find((candidate) => matches(candidate, where as Row))
      return row ? { ...row, user: db.users.find((user) => user.id === row.userId) } : null
    },
    findMany: async ({ where }: { where: object }) => rows().filter((row) => matches(row, where as Row)),
    updateMany: async ({ where, data }: { where: object; data: object }) => {
      const hit = rows().filter((row) => matches(row, where as Row))
      hit.forEach((row) => Object.assign(row, data))
      return { count: hit.length }
    },
    deleteMany: async ({ where }: { where: object }) => {
      const hit = rows().filter((row) => matches(row, where as Row))
      set(rows().filter((row) => !hit.includes(row)))
      return { count: hit.length }
    },
  })
  const prisma = {
    cliLogin: table(
      () => db.logins,
      (rows) => (db.logins = rows),
      () => ({ userId: null, createdAt: new Date() }),
    ),
    cliSession: table(
      () => db.sessions,
      (rows) => (db.sessions = rows),
      () => ({ lastUsedAt: new Date(), createdAt: new Date() }),
    ),
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
  }
  return { prisma }
})
// The browser: whoever the test says is signed in there.
vi.mock('@clerk/express', () => ({
  getAuth: (req: { headers: Record<string, string> }) =>
    req.headers['x-browser'] ? { isAuthenticated: true, userId: req.headers['x-browser'], sessionClaims: {} } : { isAuthenticated: false },
}))
vi.mock('../src/services/user-service.js', () => ({
  getOrProvisionUser: async (id: string) => db.users.find((user) => user.id === id) ?? null,
  refreshLocation: () => {},
}))

const { cliRouter } = await import('../src/routes/cli.ts')
const { requireAuth } = await import('../src/middleware/auth.ts')
const { errorHandler } = await import('../src/middleware/error.ts')
const app = express()
  .use(express.json())
  .use('/cli', cliRouter)
  .get('/who', requireAuth, (req, res) => void res.json({ id: req.user!.id }))
  .use(errorHandler)
const server = app.listen(0)
afterAll(() => void server.close())

const call = async (method: string, path: string, { body, browser, token }: { body?: object; browser?: string; token?: string } = {}) => {
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(browser && { 'x-browser': browser }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
const start = async () =>
  (await call('POST', '/cli/login', { body: { name: 'studio' } })).body.data as { secret: string; code: string; url: string }
const signIn = async (browser = 'ana') => {
  const { secret, code } = await start()
  await call('POST', '/cli/login/answer', { browser, body: { code, allow: true } })
  return (await call('POST', '/cli/token', { body: { secret } })).body.data.token as string
}

beforeEach(() => {
  db.logins = []
  db.sessions = []
  db.users = [
    { id: 'ana', emailVerified: true, blocked: false },
    { id: 'bo', emailVerified: true, blocked: false },
  ]
})

test('a terminal gets in once the browser says so, as that user, and its secret works once', async () => {
  const { secret, code, url } = await start()
  expect(code).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)
  expect(url).toContain(`/cli?code=${code}`)
  expect((await call('GET', `/cli/login?code=${code.toLowerCase().replace('-', '')}`, { browser: 'ana' })).body.data).toMatchObject({
    name: 'studio',
    code,
  })

  const waiting = call('POST', '/cli/token', { body: { secret } })
  expect((await call('POST', '/cli/login/answer', { browser: 'ana', body: { code, allow: true } })).status).toBe(204)
  const { token } = (await waiting).body.data
  expect((await call('GET', '/who', { token })).body).toEqual({ id: 'ana' })

  expect((await call('POST', '/cli/token', { body: { secret } })).status).toBe(410)
  // Neither secret is stored as it is.
  expect(JSON.stringify([db.logins, db.sessions])).not.toContain(token)
})

test('turned down, or out of time: no token', async () => {
  const refused = await start()
  await call('POST', '/cli/login/answer', { browser: 'ana', body: { code: refused.code, allow: false } })
  expect((await call('POST', '/cli/token', { body: { secret: refused.secret } })).status).toBe(410)

  const late = await start()
  db.logins[0]!.expiresAt = new Date(Date.now() - 1)
  expect((await call('POST', '/cli/login/answer', { browser: 'ana', body: { code: late.code, allow: true } })).status).toBe(404)
  expect((await call('POST', '/cli/token', { body: { secret: late.secret } })).status).toBe(410)
})

test('a code can’t be answered twice, nor without being signed in, nor by another terminal', async () => {
  const { code } = await start()
  expect((await call('POST', '/cli/login/answer', { body: { code, allow: true } })).status).toBe(401)
  const token = await signIn('bo')
  expect((await call('POST', '/cli/login/answer', { token, body: { code, allow: true } })).status).toBe(403)
  expect((await call('POST', '/cli/login/answer', { browser: 'ana', body: { code, allow: true } })).status).toBe(204)
  expect((await call('POST', '/cli/login/answer', { browser: 'bo', body: { code, allow: true } })).status).toBe(404)
})

test('signed out: by itself, from the web app (only its owner), unused too long, or its account blocked', async () => {
  const own = await signIn()
  expect((await call('DELETE', '/cli/session', { token: own })).status).toBe(204)
  expect((await call('GET', '/who', { token: own })).status).toBe(401)

  const other = await signIn()
  const [session] = (await call('GET', '/cli/sessions', { browser: 'ana' })).body.data
  expect((await call('GET', '/cli/sessions', { browser: 'bo' })).body.data).toEqual([])
  await call('DELETE', `/cli/sessions/${session.id}`, { browser: 'bo' })
  expect((await call('GET', '/who', { token: other })).status).toBe(200)
  await call('DELETE', `/cli/sessions/${session.id}`, { browser: 'ana' })
  expect((await call('GET', '/who', { token: other })).status).toBe(401)

  const unused = await signIn()
  db.sessions[0]!.lastUsedAt = new Date(Date.now() - 91 * 24 * 60 * 60_000)
  expect((await call('GET', '/who', { token: unused })).status).toBe(401)

  const blocked = await signIn()
  db.users[0]!.blocked = true
  expect((await call('GET', '/who', { token: blocked })).status).toBe(403)
})
