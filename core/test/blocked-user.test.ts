import { once } from 'node:events'
import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { gitHelperToken } from '../src/lib/crypto.ts'
import { previewOrigin } from '../src/lib/preview-url.ts'

/* Blocking someone ends what they have open, and what doesn't ask them to sign in turns them away. */

const box = 'blockedbox12'
const db = vi.hoisted(() => ({
  blocked: false,
  did: [] as string[],
  connected: true,
  repos: [{ fullName: 'maya/app', path: '/work' }],
}))
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: {
    sandbox: {
      // As the database does: a row that doesn't match the rest of `where` isn't found.
      findUnique: async ({ where }: { where: { user?: { blocked: boolean } } }) =>
        where.user && where.user.blocked !== db.blocked
          ? null
          : { id: 'blockedbox12', userId: 'u', status: 'RUNNING', tokenVersion: 1, repos: db.repos },
      findMany: async () => [{ id: 'blockedbox12' }, { id: 'other' }],
    },
    taskChat: {
      findMany: async () => [
        { id: 'chat', taskId: 'task' },
        { id: 'stuck', taskId: 'task' },
      ],
    },
    user: {
      findUnique: async () => ({ id: 'u', clerkId: 'clerk', selfHostLicensedAt: null }),
      update: async ({ data }: { data: { blocked: boolean } }) => void (db.did.push('saved'), (db.blocked = data.blocked)),
    },
  },
}))
vi.mock('../src/lib/clerk.ts', () => ({ clerk: { users: { banUser: async () => {}, unbanUser: async () => {} } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: vi.fn() }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  daemonStatus: () => ({ connected: db.connected }),
  followDaemon: () => () => {},
  callDaemon: async () => Promise.reject(new Error('refused')),
  notifyDaemon: vi.fn(),
}))
vi.mock('../src/services/sandbox-service.ts', () => ({
  ACTIVE_STATUSES: ['RUNNING'],
  sandboxToucher: async () => () => {},
  withSandboxAwake: vi.fn(),
}))
vi.mock('../src/services/sandbox-tokens.ts', () => ({ revokeSandboxTokens: async (id: string) => void db.did.push(`revoked ${id}`) }))
vi.mock('../src/services/task-service.ts', () => ({
  stopChat: async (_user: string, _task: string, id: string) => {
    if (id === 'stuck') throw new Error('no')
    db.did.push(`stopped ${id}`)
  },
}))
vi.mock('../src/services/terminal-service.ts', () => ({ endUserTerminals: (id: string) => void db.did.push(`terminals of ${id}`) }))
vi.mock('../src/services/github-service.ts', () => ({ disconnectGitHub: vi.fn(), getRepoAccess: async () => ({ token: 'ghs' }) }))
const { changeUser } = await import('../src/admin/users.ts')
const { sandboxGitRouter } = await import('../src/routes/sandbox-git.ts')
const { handlePreviewRequest } = await import('../src/services/preview-gateway.ts')

const app = express()
app.use('/sandbox-git', sandboxGitRouter)
const server = createServer((req, res) => void (handlePreviewRequest(req, res) || app(req, res)))
let port = 0
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  port = (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
})
beforeEach(() => {
  db.blocked = false
  db.did.length = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

const preview = () =>
  new Promise<number>((done, fail) =>
    get({ port, path: '/', headers: { host: new URL(previewOrigin(box, 3000)).host } }, (res) => {
      res.resume()
      done(res.statusCode!)
    }).on('error', fail),
  )
const gitLogin = async () =>
  (
    await fetch(`http://127.0.0.1:${port}/sandbox-git/credential?path=maya/app.git`, {
      headers: { authorization: `Bearer ${gitHelperToken(box, 1).token}` },
    })
  ).status

test('a block stops the agents first, then closes terminals and revokes every sandbox’s tokens', async () => {
  await changeUser('u', { blocked: true })
  expect(db.did).toEqual(['saved', 'stopped chat', 'terminals of u', `revoked ${box}`, 'revoked other'])
})

test('lifting it, or changing something else, ends nothing', async () => {
  await changeUser('u', { blocked: false })
  await changeUser('u', { role: 'USER' })
  expect(db.did).toEqual(['saved', 'saved'])
})

test('their previews and git logins are refused at once, also ones in use a moment ago', async () => {
  // The server in the sandbox isn't answering here: a 502 is past the door.
  expect(await preview()).toBe(502)
  expect(await gitLogin()).toBe(200)
  await changeUser('u', { blocked: true })
  expect(await preview()).toBe(404)
  expect(await gitLogin()).toBe(401)
  await changeUser('u', { blocked: false })
  expect(await preview()).toBe(502)
  expect(await gitLogin()).toBe(200)
})
