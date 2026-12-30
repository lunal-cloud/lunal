import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

/*
 * A repo's clone starts with its latest commit only, and the rest follows:
 * run for real, on a local repo in github.com's place, it must end up as a
 * whole clone would be.
 */

const root = mkdtempSync(join(tmpdir(), 'lunal-shallow-'))
const home = join(root, 'home')
const origin = join(root, 'github/org/app.git')
const env = {
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: `url.file://${root}/github/.insteadOf`,
  GIT_CONFIG_VALUE_0: 'https://github.com/',
}
const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

/** Holds the fetch of the history back until a test lets it go. */
let letHistoryGo = () => {}
const historyHeld = new Promise<void>((resolve) => (letHistoryGo = resolve))
const callSandbox = vi.fn(async (_user: string, _sandbox: string, _method: string, input: { command: string; env?: object }) => {
  if (input.command.includes('--unshallow')) await historyHeld
  const result = spawnSync('bash', ['-c', input.command], { env: { ...env, ...input.env }, encoding: 'utf8' })
  return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr }
})
vi.mock('../src/lib/prisma.js', () => ({
  prisma: { sandbox: { update: async ({ data }: { data: object }) => data }, user: { findUnique: async () => null } },
}))
vi.mock('../src/services/daemon-service.js', () => ({ callSandbox }))
vi.mock('../src/services/sandbox-service.js', () => ({ getSandbox: async () => ({ id: 'sandbox-abc123' }) }))
vi.mock('../src/services/github-service.js', () => ({
  BRANCH_PATTERN: /^[\w./-]+$/,
  getRepoAccess: async () => ({ fullName: 'org/app', defaultBranch: 'main', token: 't', author: { name: 'A', email: 'a@example.com' } }),
}))
const { historyFetched, prepareRepos, startWorkBranch } = await import('../src/services/repo-service.js')

const commit = (cwd: string, name: string) => {
  writeFileSync(join(cwd, name), name)
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', name)
}

beforeAll(() => {
  mkdirSync(home, { recursive: true })
  mkdirSync(origin, { recursive: true })
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  const seed = join(root, 'seed')
  git(root, 'clone', '-q', `file://${origin}`, seed)
  git(seed, 'checkout', '-q', '-B', 'main')
  commit(seed, 'one')
  git(seed, 'tag', 'v1')
  commit(seed, 'two')
  git(seed, 'checkout', '-q', '-b', 'develop')
  commit(seed, 'dev')
  git(seed, 'checkout', '-q', 'main')
  commit(seed, 'three')
  git(seed, 'push', '-q', 'origin', 'main', 'develop', 'v1')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

test('the agent can start on the latest commit, and the rest follows', async () => {
  const saved = (await prepareRepos('u', 'sandbox-abc123', [{ fullName: 'org/app', baseBranch: null }])) as unknown as {
    repoPath: string
    repos: { branch: string }[]
  }
  const clone = saved.repoPath
  // Ready before its history is: all the files, one commit, on the work branch.
  expect(['one', 'two', 'three'].every((name) => existsSync(join(clone, name)))).toBe(true)
  expect(git(clone, 'rev-list', '--count', 'HEAD')).toBe('1')
  expect(git(clone, 'branch', '--show-current')).toBe(saved.repos[0]!.branch)

  // Work done meanwhile stays, and its count of new commits is right before and after.
  commit(clone, 'work')
  expect(git(clone, 'rev-list', '--count', 'origin/main..HEAD')).toBe('1')
  letHistoryGo()
  await historyFetched('sandbox-abc123')
  expect(git(clone, 'rev-parse', '--is-shallow-repository')).toBe('false')
  expect(git(clone, 'rev-list', '--count', 'HEAD')).toBe('4')
  expect(git(clone, 'rev-list', '--count', 'origin/main..HEAD')).toBe('1')

  // As a whole clone: every branch, the tags, and the default branch known.
  const whole = join(root, 'whole')
  git(root, 'clone', '-q', 'https://github.com/org/app.git', whole)
  const refs = (cwd: string) => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes', 'refs/tags')
  expect(refs(clone)).toBe(refs(whole))
  expect(git(clone, 'config', 'remote.origin.fetch')).toBe(git(whole, 'config', 'remote.origin.fetch'))
})

test('getting it again takes the latest base, and leaves a whole history alone', async () => {
  const seed = join(root, 'seed')
  commit(seed, 'four')
  git(seed, 'push', '-q', 'origin', 'main')
  const saved = (await prepareRepos('u', 'sandbox-abc123', [{ fullName: 'org/app', baseBranch: null }], { onBase: true })) as unknown as {
    repoPath: string
  }
  await historyFetched('sandbox-abc123')
  expect(existsSync(join(saved.repoPath, 'four'))).toBe(true)
  expect(git(saved.repoPath, 'branch', '--show-current')).toBe('main')
  expect(git(saved.repoPath, 'rev-list', '--count', 'HEAD')).toBe('4')
})

test('in a machine set up before, what its setup changed stays, and newer commits are told of', async () => {
  const seed = join(root, 'seed')
  const repos = [{ fullName: 'org/app', baseBranch: null }]
  const again = async () => {
    const changes: string[] = []
    const saved = (await prepareRepos('u', 'sandbox-abc123', repos, {
      onBase: true,
      keep: (change) => changes.push(change),
    })) as unknown as {
      repoPath: string
      repos: object[]
    }
    await historyFetched('sandbox-abc123')
    return { ...saved, changes }
  }
  const { repoPath: clone } = await again()
  writeFileSync(join(clone, 'one'), 'changed by setup')
  expect((await again()).changes).toEqual([])
  commit(seed, 'five')
  git(seed, 'push', '-q', 'origin', 'main')
  const newer = await again()
  expect(newer.changes).toEqual(['newer'])
  expect(existsSync(join(clone, 'five'))).toBe(true)
  expect(git(clone, 'status', '--porcelain')).toBe('M one')

  // The task's branch, right where they are.
  const branched = (await startWorkBranch('u', { id: 'sandbox-abc123', ...newer } as never, 'Add search')) as unknown as {
    repos: { branch: string }[]
  }
  expect(branched.repos[0]!.branch).toBe('lunal/add-search-abc123')
  expect(git(clone, 'branch', '--show-current')).toBe('lunal/add-search-abc123')
  expect(git(clone, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'HEAD'))
})
