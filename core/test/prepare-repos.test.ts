import { beforeEach, expect, test, vi } from 'vitest'

/* Getting an environment's repos into a sandbox: all at once, in the order they're listed. */

const callSandbox = vi.fn()
const update = vi.fn(async ({ data }: { data: object }) => data)
vi.mock('../src/lib/prisma.js', () => ({ prisma: { sandbox: { update }, user: { findUnique: async () => null } } }))
vi.mock('../src/services/daemon-service.js', () => ({ callSandbox }))
vi.mock('../src/services/sandbox-service.js', () => ({ getSandbox: async () => ({ id: 'sandbox-abc123' }) }))
vi.mock('../src/services/github-service.js', () => ({
  BRANCH_PATTERN: /^[\w./-]+$/,
  getRepoAccess: async (_user: string, fullName: string) => ({
    fullName,
    defaultBranch: 'main',
    token: 't',
    author: { name: 'A', email: 'a@example.com' },
  }),
}))
const { historyFetched, prepareRepos } = await import('../src/services/repo-service.js')

const repos = ['org/one', 'org/two', 'org/three'].map((fullName) => ({ fullName, baseBranch: null }))
/** Answers clones with `clone`; the history that follows them just comes (shallow-clone.test.ts has it for real). */
const answerClones = (clone: (name: string) => Promise<object>) =>
  callSandbox.mockImplementation(async (_user, _sandbox, _method, { command }: { command: string }) =>
    command.includes('--unshallow') ? { exitCode: 0, stdout: '', stderr: '' } : clone(nameIn(command)),
  )
/** The folder a clone script is for. */
const nameIn = (command: string) => /github\.com\/org\/(\w+)\.git/.exec(command)![1]!
const done = (name: string) => ({ exitCode: 0, stdout: `__LUNAL_RESULT__/home/user/workspace/${name}\n`, stderr: '' })

beforeEach(() => {
  callSandbox.mockReset()
  update.mockClear()
})

test('clones go side by side, and keep their order whichever ends first', async () => {
  const finish = new Map<string, () => void>()
  answerClones((name) => new Promise((resolve) => finish.set(name, () => resolve(done(name)))))
  const ready = prepareRepos('u', 'sandbox-abc123', repos, { onBase: true })
  await vi.waitFor(() => expect([...finish.keys()].sort()).toEqual(['one', 'three', 'two']))
  for (const name of ['three', 'one', 'two']) finish.get(name)!()
  const saved = (await ready) as unknown as { repos: { fullName: string }[]; repoPath: string }
  expect(saved.repos.map((repo) => repo.fullName)).toEqual(['org/one', 'org/two', 'org/three'])
  expect(saved.repoPath).toBe('/home/user/workspace')
  await historyFetched('sandbox-abc123')
})

test('one that fails is told only once the others have ended', async () => {
  let ended = false
  answerClones(async (name) => {
    if (name === 'one') return { exitCode: 128, stdout: '', stderr: 'no access' }
    await new Promise((resolve) => setTimeout(resolve, 20))
    ended = true
    return done(name)
  })
  await expect(prepareRepos('u', 'sandbox-abc123', repos, { onBase: true })).rejects.toThrow("Couldn't clone org/one: no access")
  expect(ended).toBe(true)
  expect(update).not.toHaveBeenCalled()
})
