import { generateKeyPairSync } from 'node:crypto'
import { beforeEach, expect, test, vi } from 'vitest'

/* Making a new repo on GitHub, and where that's offered. GitHub is a stand-in: nothing here reaches it. */

Object.assign(process.env, {
  GITHUB_APP_SLUG: 'test-app',
  GITHUB_APP_CLIENT_ID: 'Iv1.test',
  GITHUB_APP_CLIENT_SECRET: 'secret',
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
})

const findUnique = vi.fn()
vi.mock('../src/lib/prisma.js', () => ({ prisma: { gitHubConnection: { findUnique } } }))
const { encrypt } = await import('../src/lib/crypto.js')

const USER = 'user-1'
const connection = {
  id: 'c1',
  userId: USER,
  githubUserId: 7,
  login: 'maya',
  avatarUrl: null,
  secret: encrypt(JSON.stringify({ accessToken: 'user-token' }), `github-connection:${USER}`),
}

const install = (login: string, type: 'User' | 'Organization', id: number, permissions: Record<string, string>) => ({
  id: id * 10,
  html_url: `https://github.com/settings/installations/${id * 10}`,
  repository_selection: 'selected',
  permissions: { contents: 'write', ...permissions },
  account: { id, login, avatar_url: '', type },
})
const creates = { repository_creation: 'write' }

/** GitHub's answers: where the app is installed, what it asks for, and what making a repo gives. */
let installations: object[]
let appPermissions: Record<string, string>
let creating: { status: number; body: object }
const calls: { method: string; path: string; body: unknown; token: string | undefined }[] = []

const madeRepo = (fullName: string) => ({
  name: fullName.split('/')[1],
  full_name: fullName,
  private: true,
  default_branch: 'main',
  pushed_at: '2027-01-01T00:00:00Z',
  owner: { login: fullName.split('/')[0] },
})

vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string; headers: Record<string, string> }) => {
  const path = url.replace('https://api.github.com', '')
  const method = init.method ?? 'GET'
  calls.push({ method, path, body: init.body && JSON.parse(init.body), token: init.headers.Authorization })
  if (path.startsWith('/user/installations')) return Response.json({ installations })
  if (path === '/app') return Response.json({ permissions: appPermissions })
  return Response.json(creating.body, { status: creating.status })
})

/** The service anew each time: it keeps what the app asks for. */
const service = async () => {
  vi.resetModules()
  return import('../src/services/github-service.js')
}
const offered = async () => {
  const status = await (await service()).getGitHubStatus(USER)
  return 'installations' in status ? status.installations!.map((i) => [i.account, 'repoCreation' in i && i.repoCreation]) : []
}
const made = () => calls.filter((call) => call.method === 'POST')

beforeEach(() => {
  calls.length = 0
  findUnique.mockResolvedValue(connection)
  installations = [install('maya', 'User', 7, creates), install('acme', 'Organization', 8, creates)]
  appPermissions = creates
  creating = { status: 201, body: madeRepo('maya/app') }
})

test('in your own account: made as you, with a first commit to start tasks from', async () => {
  const repo = await (await service()).createRepo(USER, { owner: 'maya', name: 'app', private: true })
  expect(made()).toEqual([
    { method: 'POST', path: '/user/repos', body: { name: 'app', private: true, auto_init: true }, token: 'Bearer user-token' },
  ])
  expect(repo).toEqual({ fullName: 'maya/app', private: true, defaultBranch: 'main', pushedAt: '2027-01-01T00:00:00Z', canPush: true })
})

test('in an organization, whatever the case its name is typed in', async () => {
  creating.body = madeRepo('acme/app')
  const repo = await (await service()).createRepo(USER, { owner: 'ACME', name: 'app', private: false })
  expect(made().map((call) => call.path)).toEqual(['/orgs/acme/repos'])
  expect(repo.fullName).toBe('acme/app')
})

test("never in someone else's own account, which would put it in yours", async () => {
  installations.push(install('friend', 'User', 9, creates))
  await expect((await service()).createRepo(USER, { owner: 'friend', name: 'app', private: true })).rejects.toMatchObject({ status: 403 })
  expect(made()).toEqual([])
})

test('not where the app is missing, or its permission is not approved yet', async () => {
  installations = [install('acme', 'Organization', 8, {})]
  const { createRepo } = await service()
  await expect(createRepo(USER, { owner: 'other', name: 'app', private: true })).rejects.toMatchObject({ status: 404 })
  await expect(createRepo(USER, { owner: 'acme', name: 'app', private: true })).rejects.toMatchObject({
    code: 'github_repo_creation_not_allowed',
  })
  expect(made()).toEqual([])
})

test.each([
  [
    422,
    { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] },
    409,
    'maya/app already exists.',
  ],
  [422, { message: 'Repository creation failed.', errors: ['Public repos are off here.'] }, 400, 'Public repos are off here.'],
  [422, { message: 'Validation failed' }, 400, 'Validation failed'],
  [403, { message: 'Resource not accessible by integration' }, 403, "GitHub didn't let you create a repository in maya."],
  [403, { message: 'API rate limit exceeded' }, 429, 'rate limiting'],
  [401, { message: 'Bad credentials' }, 409, 'Reconnect GitHub'],
])('GitHub says no (%i %o)', async (status, body, ours, message) => {
  creating = { status, body }
  const attempt = (await service()).createRepo(USER, { owner: 'maya', name: 'app', private: true })
  await expect(attempt).rejects.toMatchObject({ status: ours, message: expect.stringContaining(message) })
})

test('offered where it can be done, or could once approved', async () => {
  installations = [
    install('maya', 'User', 7, creates),
    install('acme', 'Organization', 8, {}),
    install('friend', 'User', 9, creates),
    install('old', 'Organization', 10, { administration: 'write' }),
  ]
  expect(await offered()).toEqual([
    ['maya', 'ready'],
    ['acme', 'needs_approval'],
    ['friend', 'unavailable'],
    ['old', 'ready'],
  ])
})

test("not offered by an app that doesn't ask for it: there's nothing to approve", async () => {
  installations = [install('maya', 'User', 7, {})]
  appPermissions = { contents: 'write' }
  expect(await offered()).toEqual([['maya', 'unavailable']])
})

test('names GitHub would take, and not the rest', async () => {
  const { REPO_NAME_PATTERN } = await service()
  for (const name of ['app', 'my-app_2.0', '.github', 'a'.repeat(100)]) expect(REPO_NAME_PATTERN.test(name)).toBe(true)
  for (const name of ['', '.', '..', 'my app', 'a/b', 'é', 'a'.repeat(101)]) expect(REPO_NAME_PATTERN.test(name)).toBe(false)
})
