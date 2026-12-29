import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

/*
 * The scripts that clone and restore repos, run by a real shell and git
 * against a private repo: a local server that, like GitHub, turns away any
 * request that isn't signed in. Clones leave old file contents behind, so
 * this is what catches a git command that needs one and doesn't sign in.
 */

vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }))
vi.mock('../src/services/daemon-service.js', () => ({ callSandbox: vi.fn() }))
vi.mock('../src/services/sandbox-service.js', () => ({ getSandbox: vi.fn() }))
const { authEnv, forEachRepo, prepareScript } = await import('../src/services/repo-service.js')
const { restoreScript, snapshotScript } = await import('../src/services/snapshot-service.js')

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lunal-clone-')))
const origin = join(root, 'srv/acme/app.git')
const seed = join(root, 'seed')
const access = { fullName: 'acme/app', author: { name: 'mona', email: 'mona@example.com' }, token: 'secret' }
const auth = authEnv(access as never)
const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }

let server: Server
let url = ''
let refused = 0
let home = ''
let homes = 0

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    env: gitEnv,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim()

/** A commit on main, pushed. */
const push = (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(seed, name), text)
  git(seed, 'add', '-A')
  git(seed, 'commit', '-qm', 'change')
  git(seed, 'push', '-q', origin, 'main')
  return git(seed, 'rev-parse', 'HEAD')
}

/** Runs a script as the daemon does, with GitHub played by the local server. */
const run = (script: string, env: Record<string, string> = auth) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn('bash', ['-c', script.replaceAll('https://github.com/', url)], { env: { ...gitEnv, HOME: home, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (data) => (stdout += data))
    child.stderr.on('data', (data) => (stderr += data))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })

const missing = (repo: string) =>
  git(repo, 'rev-list', '--objects', '--all', '--missing=print')
    .split('\n')
    .filter((line) => line.startsWith('?')).length

beforeAll(async () => {
  mkdirSync(origin, { recursive: true })
  mkdirSync(seed)
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  git(origin, 'config', 'uploadpack.allowFilter', 'true')
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  git(seed, 'init', '-q', '-b', 'main')
  server = createServer((request, response) => {
    if (request.headers.authorization !== `basic ${auth.GIT_AUTH}`) {
      refused++
      response.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end()
      return
    }
    const { pathname, search } = new URL(request.url!, 'http://localhost')
    const backend = spawn('git', ['http-backend'], {
      env: {
        ...gitEnv,
        GIT_PROJECT_ROOT: join(root, 'srv'),
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: pathname,
        QUERY_STRING: search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: String(request.headers['content-encoding'] ?? ''),
        GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      },
    })
    request.pipe(backend.stdin)
    const chunks: Buffer[] = []
    backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    backend.on('close', () => {
      const output = Buffer.concat(chunks)
      const split = output.indexOf('\r\n\r\n')
      const headers = output
        .subarray(0, split)
        .toString()
        .split('\r\n')
        .map((line) => line.split(/: (.*)/s).slice(0, 2) as [string, string])
      const status = headers.find(([name]) => name.toLowerCase() === 'status')
      response.writeHead(status ? parseInt(status[1]) : 200, Object.fromEntries(headers.filter((header) => header !== status)))
      response.end(output.subarray(split + 4))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  push({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  push({ 'a.txt': 'two\n' })
})

afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  home = join(root, `home${++homes}`)
  mkdirSync(home)
  refused = 0
})

it('clones the branch with all its history, but not the contents of old versions', async () => {
  const result = await run(prepareScript({ access, base: 'main', newBranch: 'lunal/fix', folder: 'app' }))
  const repo = join(home, 'workspace/app')
  expect(result).toMatchObject({ code: 0, stdout: `__LUNAL_RESULT__${repo}\n` })
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('two\n')
  expect(git(repo, 'branch', '--show-current')).toBe('lunal/fix')
  expect(git(repo, 'rev-list', '--count', 'HEAD')).toBe('2')
  expect(missing(repo)).toBe(1)
  // The token isn't left in the clone.
  expect(readFileSync(join(repo, '.git/config'), 'utf8')).not.toContain(auth.GIT_AUTH)
})

it('says why a clone failed', async () => {
  const result = await run(prepareScript({ access, base: 'nope', newBranch: null, folder: 'app' }))
  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('nope')
})

it('brings a clone that’s there already up to the latest base, signed in for the new files', async () => {
  const prepare = prepareScript({ access, base: 'main', newBranch: null, folder: 'app' })
  expect((await run(prepare)).code).toBe(0)
  push({ 'c.txt': 'new file\n', 'b.txt': 'b2\n' })
  expect(await run(prepare)).toMatchObject({ code: 0, stderr: '' })
  expect(readFileSync(join(home, 'workspace/app/c.txt'), 'utf8')).toBe('new file\n')
  expect(refused).toBe(0)
})

it('restores saved work whose base has since moved on, with contents the new clone doesn’t have', async () => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n')
  const baseCommit = push({ 'big.txt': `${long}\n`, 'other.txt': 'as it was\n' })
  await run(prepareScript({ access, base: 'main', newBranch: 'lunal/work', folder: 'app' }))
  const repo = join(home, 'workspace/app')
  // One file staged, one not: saved as snapshotSandbox does, a commit for each, bundled since the base.
  writeFileSync(join(repo, 'staged.txt'), 'staged\n')
  git(repo, 'add', 'staged.txt')
  git(repo, 'commit', '-qm', 'staged')
  const stagedCommit = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'big.txt'), `${long}\nmine\n`)
  git(repo, 'commit', '-qam', 'rest')
  const snapshotCommit = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'bundle', 'create', '--quiet', join(home, 'repo.bundle'), 'HEAD', '--branches', `^${baseCommit}`)
  rmSync(repo, { recursive: true, force: true })
  // The base rewrites both files, so a new clone lacks what the work was based on.
  push({ 'big.txt': 'rewritten\n', 'other.txt': 'rewritten\n' })

  const saved = {
    fullName: 'acme/app',
    baseBranch: 'main',
    baseCommit,
    workBranch: 'lunal/work',
    snapshotCommit,
    stagedCommit,
    currentBranch: 'lunal/work',
    path: repo,
    pullRequestUrl: null,
    bundle: 'repo.bundle',
  }
  const result = await run(restoreScript(home, saved, access))
  expect(result).toMatchObject({ code: 0, stdout: '__LUNAL_SNAPSHOT__ok\n' })
  expect(refused).toBe(0)
  expect(readFileSync(join(repo, 'big.txt'), 'utf8')).toBe(`${long}\nmine\n`)
  expect(readFileSync(join(repo, 'other.txt'), 'utf8')).toBe('as it was\n')
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(baseCommit)
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('staged.txt')
  expect(git(repo, 'diff', '--name-only')).toBe('big.txt')
})

it('saves a branch based on one fetched after the clone, signed in for the contents the fetch left behind', async () => {
  await run(prepareScript({ access, base: 'main', newBranch: 'lunal/work', folder: 'app' }))
  const repo = join(home, 'workspace/app')
  // A teammate's branch: two commits, so the first's version of the file isn't in any checkout.
  git(seed, 'checkout', '-qb', 'theirs')
  for (const text of ['first\n', 'second\n']) {
    writeFileSync(join(seed, 'theirs.txt'), text)
    git(seed, 'add', '-A')
    git(seed, 'commit', '-qm', 'theirs')
  }
  git(seed, 'push', '-q', origin, 'theirs')
  git(seed, 'checkout', '-q', 'main')
  const signedIn = ['-c', `http.${url}.extraheader=AUTHORIZATION: basic ${auth.GIT_AUTH}`]
  // Not the sync git(): the server is in this process.
  const fetched = await run(`cd '${repo}' && git ${signedIn.map((arg) => `'${arg}'`).join(' ')} fetch -q origin theirs:mine`)
  expect(fetched).toMatchObject({ code: 0 })
  expect(missing(repo)).toBeGreaterThan(0)
  writeFileSync(join(repo, 'loose.txt'), 'loose\n')

  const script = snapshotScript([{ path: repo, baseBranch: 'main' }] as Parameters<typeof snapshotScript>[0])
  const env = { TMPDIR: home, GIT_TERMINAL_PROMPT: '0' }
  // Without access the save fails, and leaves the work as it was.
  expect((await run(script, env)).code).not.toBe(0)
  expect(git(repo, 'status', '--porcelain')).toBe('?? loose.txt')
  refused = 0

  const result = await run(script, { ...env, GIT_AUTH_0: auth.GIT_AUTH })
  expect(result.code, result.stderr).toBe(0)
  expect(refused).toBe(0)
  const dir = result.stdout.split('__LUNAL_SNAPSHOT__')[1]!.split(' ')[0]!
  expect(git(repo, 'bundle', 'list-heads', join(dir, 'repo-0.bundle'))).toContain('refs/heads/mine')
  expect(git(repo, 'status', '--porcelain')).toBe('?? loose.txt')
  expect(readFileSync(join(repo, '.git/config'), 'utf8')).not.toContain(auth.GIT_AUTH)
})

/** Puts a git in front of the real one that notes its command lines and, when old, lacks what newer versions brought. */
const wrapGit = (old: boolean) => {
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const lines = [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${join(home, 'commands')}'`,
    ...(old
      ? [
          'unset GIT_CONFIG_COUNT',
          'case "$*" in *"clone -h") echo "usage: git clone"; exit 129 ;; esac',
          'case "$*" in *--filter*) echo "unknown option" >&2; exit 129 ;; esac',
        ]
      : []),
    `exec '${real}' "$@"`,
  ]
  writeFileSync(join(bin, 'git'), lines.join('\n'))
  chmodSync(join(bin, 'git'), 0o755)
  return { ...auth, PATH: `${bin}:${process.env.PATH}` }
}

it('keeps the token off git’s command line', async () => {
  const result = await run(prepareScript({ access, base: 'main', newBranch: null, folder: 'app' }), wrapGit(false))
  expect(result.code, result.stderr).toBe(0)
  const commands = readFileSync(join(home, 'commands'), 'utf8')
  expect(commands).toContain('clone --quiet --filter=blob:none')
  expect(commands).not.toContain(auth.GIT_AUTH)
})

it('clones everything, still signed in, where git is too old for lighter clones', async () => {
  const result = await run(prepareScript({ access, base: 'main', newBranch: null, folder: 'app' }), wrapGit(true))
  expect(result.code, result.stderr).toBe(0)
  expect(refused).toBe(0)
  expect(missing(join(home, 'workspace/app'))).toBe(0)
})

it('works on a few repos at once, in order, and lets them all finish before failing', async () => {
  let running = 0
  let most = 0
  const finished: number[] = []
  const work = async (n: number) => {
    most = Math.max(most, ++running)
    await new Promise((resolve) => setTimeout(resolve, n === 1 ? 1 : 15))
    running--
    finished.push(n)
    if (n === 1) throw new Error('no access')
    return n * 10
  }
  expect(await forEachRepo([2, 3, 4, 5, 6, 7], work)).toEqual([20, 30, 40, 50, 60, 70])
  expect(most).toBe(4)
  finished.length = 0
  await expect(forEachRepo([2, 1, 3], work)).rejects.toThrow('no access')
  expect(finished.sort()).toEqual([1, 2, 3])
})
