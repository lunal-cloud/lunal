import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { Environment, EnvironmentSnapshot, Sandbox } from '../src/generated/prisma/client.js'

/*
 * An environment's saved machine, for real as far as a test can: each sandbox
 * is a home folder, its commands run in bash and git there, and a snapshot is
 * a copy of the folder. Only the provider, the daemon and the database are fakes.
 */

const root = mkdtempSync(join(tmpdir(), 'lunal-machines-'))
const origin = join(root, 'github/org/app.git')
const seed = join(root, 'seed')
const home = (id: string) => join(root, 'machines', id)
const shellEnv = (at: string) => ({
  PATH: process.env.PATH,
  HOME: at,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: `url.file://${root}/github/.insteadOf`,
  GIT_CONFIG_VALUE_0: 'https://github.com/',
})
const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', args, { cwd, env: shellEnv(root), encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}
const push = (name: string, content = name) => {
  writeFileSync(join(seed, name), content)
  git(seed, 'add', '-A')
  git(seed, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', name)
  git(seed, 'push', '-q', 'origin', 'main')
}

const db = {
  sandboxes: new Map<string, Sandbox>(),
  rows: [] as EnvironmentSnapshot[],
  unused: [] as { id: string; externalId: string; createdAt: Date; tryAt: Date }[],
  prepareAhead: true,
}
const provider = { create: vi.fn(), destroyed: [] as string[], deleted: [] as string[], inUse: [] as string[], log: [] as string[] }

type Where = Record<string, unknown>
const matches = (row: object, where: Where) =>
  Object.entries(where).every(([key, value]) => {
    const has = (row as Where)[key]
    return value instanceof Date ? (has as Date)?.getTime() === value.getTime() : has === value
  })
/** The clock rows are stamped with: each write a moment later, as in a database. */
let tick = Date.now()
vi.mock('../src/lib/prisma.js', () => {
  const prisma = {
    $transaction: (work: (tx: object) => unknown) => work(prisma),
    user: { findUnique: async () => null },
    providerCredential: {
      findFirst: async () => (db.prepareAhead ? { provider: 'fake' } : null),
      findMany: async () => [{ provider: 'fake' }],
    },
    sandbox: {
      update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(db.sandboxes.get(where.id)!, data),
    },
    environmentSnapshot: {
      findUnique: async ({ where }: { where: { environmentId_credentialId_size: Where } }) => {
        const row = db.rows.find((row) => matches(row, where.environmentId_credentialId_size))
        return row ? { ...row } : null
      },
      create: async ({ data }: { data: object }) => {
        const row = { id: `row${++tick}`, status: 'BUILDING', externalId: null, builtAt: null, updatedAt: new Date(++tick), ...data }
        db.rows.push(row as unknown as EnvironmentSnapshot)
        return { ...row }
      },
      updateMany: async ({ where, data }: { where: Where; data: object }) => {
        const found = db.rows.filter((row) => matches(row, where))
        for (const row of found) Object.assign(row, data, { updatedAt: new Date(++tick) })
        return { count: found.length }
      },
      updateManyAndReturn: async ({ where, data }: { where: Where; data: object }) => {
        const found = db.rows.filter((row) => matches(row, where))
        for (const row of found) Object.assign(row, data, { updatedAt: new Date(++tick) })
        return found.map((row) => ({ ...row }))
      },
      deleteMany: async ({ where }: { where: Where }) => {
        db.rows = db.rows.filter((row) => !matches(row, where))
      },
      count: async ({ where }: { where: Where }) => db.rows.filter((row) => matches(row, where)).length,
    },
    unusedSnapshot: {
      createMany: async ({ data }: { data: object[] }) => {
        for (const row of data) db.unused.push({ id: `unused${++tick}`, createdAt: new Date(), tryAt: new Date(), ...row } as never)
      },
      // The sweep's conditions (due, a valid key) are unused-snapshots.test.ts's.
      findMany: async ({ where: { externalId } }: { where: { externalId?: string } }) =>
        db.unused.filter((row) => !externalId || row.externalId === externalId).map((row) => ({ ...row, credential: { id: 'key' } })),
      updateMany: async ({ where, data }: { where: Where; data: object }) => {
        const found = db.unused.filter((row) => matches(row, where))
        for (const row of found) Object.assign(row, data)
        return { count: found.length }
      },
      deleteMany: async ({ where }: { where: Where }) => {
        db.unused = db.unused.filter((row) => !matches(row, where))
      },
    },
  }
  return { prisma }
})
vi.mock('../src/services/sandbox-setup.js', async (original) => ({
  ...(await original<typeof import('../src/services/sandbox-setup.js')>()),
  markSetup: async (id: string, done: object) => {
    const row = db.sandboxes.get(id)!
    row.setup = { ...(row.setup as object), ...done }
  },
}))
vi.mock('../src/services/sandbox-service.js', () => ({
  canSnapshot: () => true,
  createSandbox: async (_user: string, input: { id: string; purpose?: string; snapshot?: string; env?: object }) => {
    provider.create(input)
    const template = input.snapshot ? `snapshot:${input.snapshot}` : null
    db.sandboxes.set(input.id, { id: input.id, template, repos: null, repoPath: null, setup: null } as unknown as Sandbox)
    if (input.snapshot === 'broken') throw new Error('no such snapshot')
    if (input.snapshot) cpSync(home(input.snapshot), home(input.id), { recursive: true })
    else mkdirSync(home(input.id), { recursive: true })
    return db.sandboxes.get(input.id)
  },
  getSandbox: async (_user: string, id: string) => ({ ...db.sandboxes.get(id)! }),
  destroySandbox: async (_user: string, id: string) => void provider.destroyed.push(id),
  execOnProvider: async (_user: string, _id: string, { command }: { command: string }) =>
    void provider.log.push(command.includes('pkill') ? 'daemon stopped' : command),
  snapshotOnProvider: async (_user: string, id: string) => {
    provider.log.push('saved')
    const saved = `snap${++tick}`
    cpSync(home(id), home(saved), { recursive: true })
    return saved
  },
  deleteProviderSnapshot: async (_key: object, id: string) => {
    if (provider.inUse.includes(id)) throw new Error('snapshot is still in use by 1 active session')
    provider.deleted.push(id)
  },
}))
const run = (id: string, command: string, env: object = {}) =>
  new Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }>((resolve) => {
    const child = spawn('bash', ['-c', command], { env: { ...shellEnv(home(id)), ...env } })
    let [stdout, stderr] = ['', '']
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (exitCode) => resolve({ exitCode, stdout, stderr, timedOut: false }))
  })
vi.mock('../src/services/daemon-service.js', () => ({
  BINARY: 'lunal-daemon',
  SHELLS: 'lunal-shells',
  DAEMON_LOG: '/tmp/lunal-daemon.log',
  ensureDaemon: async () => {},
  callSandbox: async (_user: string, id: string, _method: string, input: { command: string; env?: object }) => {
    const result = await run(id, input.command, input.env)
    if (provider.destroyed.includes(id)) throw new Error('the sandbox is gone')
    return result
  },
}))
vi.mock('../src/services/agent-run-service.js', () => ({ installAgentAhead: async () => {} }))
vi.mock('../src/services/billing-service.js', () => ({ requireLicense: async () => {} }))
vi.mock('../src/services/github-service.js', () => ({
  BRANCH_PATTERN: /^[\w./-]+$/,
  getRepoAccess: async () => ({ fullName: 'org/app', defaultBranch: 'main', token: 't', author: { name: 'A', email: 'a@example.com' } }),
}))
const { encrypt } = await import('../src/lib/crypto.js')
const { needsBuild, refreshSavedMachine } = await import('../src/services/environment-snapshots.js')
const { prepareRepos } = await import('../src/services/repo-service.js')
const { updateEnvFiles } = await import('../src/services/sandbox-vars.js')
const { runEnvironmentScripts } = await import('../src/services/script-service.js')
const { releaseSpares } = await import('../src/services/spare-sandboxes.js')
const { startSandbox } = await import('../src/services/start-sandbox.js')
const { sweepUnusedSnapshots } = await import('../src/services/unused-snapshots.js')

const repos = [{ fullName: 'org/app', baseBranch: null }]
const seal = (vars: object) => encrypt(JSON.stringify(vars), 'environment-vars:u')
const environment = (over: Partial<Environment> = {}) =>
  ({
    id: 'env',
    userId: 'u',
    repos,
    setupScript: 'echo "$SHARED" > installed; echo ran >> ../setups; echo "MADE_BY_SETUP=1" >> .env; echo changed > config',
    updateScript: '',
    startScript: '',
    repoScripts: null,
    envVars: seal({ SHARED: 'shared-value' }),
    repoEnvVars: seal({ 'org/app': { SECRET: 'secret-value' } }),
    updatedAt: new Date(0),
    ...over,
  }) as unknown as Environment
const machine = { credentialId: 'key', size: null, os: null }
const build = (env = environment()) => refreshSavedMachine(env, machine, null)
/** What a task's start does with its sandbox, from having none to having its scripts run. */
const start = async (env = environment()) => {
  const made = await startSandbox('u', { ...machine, environment: env, repos })
  const stale = vi.fn()
  const sandbox = await prepareRepos('u', made.id, repos, {
    onBase: true,
    ...(made.template && { keep: (change) => change === 'stale' && stale() }),
  })
  await updateEnvFiles('u', sandbox, env)
  await runEnvironmentScripts('u', sandbox, env, async () => {})
  const file = (name: string) => readFileSync(join(sandbox.repoPath!, name), 'utf8')
  const setups = () =>
    readFileSync(join(home(made.id), 'workspace/setups'), 'utf8')
      .trim()
      .split('\n').length
  return { made, sandbox, stale, file, setups }
}

beforeAll(() => {
  mkdirSync(origin, { recursive: true })
  mkdirSync(join(root, 'machines'), { recursive: true })
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  git(root, 'clone', '-q', `file://${origin}`, seed)
  git(seed, 'checkout', '-q', '-B', 'main')
  push('config', 'original')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))
beforeEach(() => {
  db.rows = []
  db.unused = []
  db.prepareAhead = true
  provider.create.mockClear()
  provider.destroyed = []
  provider.deleted = []
  provider.inUse = []
  provider.log = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

test('it’s set up once on a sandbox of its own, and saved without our variables', async () => {
  await build()
  const [row] = db.rows
  expect(row).toMatchObject({ status: 'READY', provider: 'fake', size: '', commit: git(seed, 'rev-parse', 'HEAD') })
  const made = provider.create.mock.calls[0]![0]
  expect(made).toMatchObject({ purpose: 'snapshot' })
  expect(made.env).toBeUndefined()
  expect(provider.log).toEqual(['daemon stopped', 'saved'])
  expect(provider.destroyed).toEqual([made.id])
  const saved = join(home(row!.externalId!), 'workspace/app')
  // The setup had the variables; the file keeps only what the setup wrote there.
  expect(readFileSync(join(saved, 'installed'), 'utf8')).toBe('shared-value\n')
  expect(readFileSync(join(saved, '.env'), 'utf8')).toBe('MADE_BY_SETUP=1\n')
  // Up to date: left alone.
  await build()
  expect(provider.create).toHaveBeenCalledTimes(1)
})

test('a task starts from it, with its files and variables, and setup isn’t run again', async () => {
  await build()
  const task = await start()
  expect(task.made.template).toBe(`snapshot:${db.rows[0]!.externalId}`)
  expect(task.setups()).toBe(1)
  expect(task.file('.env')).toBe('MADE_BY_SETUP=1\nSECRET=secret-value\n')
  expect(task.file('config')).toBe('changed\n')
  expect(task.stale).not.toHaveBeenCalled()
})

test('newer commits come in: setup catches up on top, or the update script does alone', async () => {
  const updating = environment({ updateScript: 'echo updated > updated' })
  await build()
  push('newer')
  const caught = await start()
  expect(caught.file('newer')).toBe('newer')
  expect(caught.setups()).toBe(2)
  // The hash doesn't cover the environment's update script: the same machine serves.
  const updated = await start(updating)
  expect(updated.made.template).toBeTruthy()
  expect(updated.setups()).toBe(1)
  expect(updated.file('updated')).toBe('updated\n')
})

test('a commit that clashes with what setup changed is cloned anew, and set up from the start', async () => {
  await build()
  push('config', 'from upstream')
  const task = await start()
  expect(task.stale).toHaveBeenCalledOnce()
  expect(git(task.sandbox.repoPath!, 'show', 'HEAD:config')).toBe('from upstream')
  expect(task.file('installed')).toBe('shared-value\n')
})

test('a changed environment doesn’t use it, and gets a new one in its place', async () => {
  await build()
  const old = db.rows[0]!.externalId
  const edited = environment({ setupScript: 'echo other > installed' })
  const task = await start(edited)
  expect(task.made.template).toBeNull()
  expect(task.file('installed')).toBe('other\n')
  await build(edited)
  expect(db.rows).toHaveLength(1)
  expect(db.rows[0]!.externalId).not.toBe(old)
  expect(provider.deleted).toEqual([old])
})

test('one a sandbox still uses when it’s replaced is deleted later', async () => {
  await build()
  const old = db.rows[0]!.externalId!
  provider.inUse = [old]
  await build(environment({ setupScript: 'echo other > installed' }))
  expect(db.rows[0]).toMatchObject({ status: 'READY' })
  expect(db.unused).toMatchObject([{ externalId: old, credentialId: 'key' }])
  provider.inUse = []
  await sweepUnusedSnapshots()
  expect(provider.deleted).toEqual([old])
  expect(db.unused).toEqual([])
})

test('one another build saved meanwhile is deleted when this one takes its place', async () => {
  await build()
  const old = db.rows[0]!.externalId!
  const building = build(environment({ setupScript: `until [ -f "${root}/second" ]; do sleep 0.05; done` }))
  await vi.waitFor(() => expect(db.sandboxes.get(provider.create.mock.calls[1]?.[0].id)?.repoPath).toBeTruthy())
  // Another server took this build for stuck, and finished first: it deleted the old one.
  Object.assign(db.rows[0]!, { externalId: 'theirs', status: 'READY' })
  writeFileSync(join(root, 'second'), '')
  await building
  expect(db.rows[0]).toMatchObject({ status: 'READY' })
  expect(db.rows[0]!.externalId).not.toBe('theirs')
  expect(provider.deleted).toEqual(['theirs'])
  expect(provider.deleted).not.toContain(old)
  expect(db.unused).toEqual([])
})

test('one saved for an environment deleted meanwhile is deleted too, and none is when its row still has it', async () => {
  const slow = environment({ setupScript: `until [ -f "${root}/gone" ]; do sleep 0.05; done` })
  const building = build(slow)
  await vi.waitFor(() => expect(db.sandboxes.get(provider.create.mock.calls[0]?.[0].id)?.repoPath).toBeTruthy())
  db.rows = []
  writeFileSync(join(root, 'gone'), '')
  await building
  expect(provider.deleted).toHaveLength(1)
  expect(db.unused).toEqual([])

  await build()
  db.unused = [{ id: 'mistake', externalId: db.rows[0]!.externalId!, createdAt: new Date(), tryAt: new Date() }]
  await sweepUnusedSnapshots()
  expect(provider.deleted).toHaveLength(1)
  expect(db.unused).toEqual([])
})

test('one that can’t be started from falls back to a plain sandbox, and is dropped', async () => {
  await build()
  db.rows[0]!.externalId = 'broken'
  const task = await start()
  expect(task.made.template).toBeNull()
  expect(task.setups()).toBe(1)
  await vi.waitFor(() => expect(provider.deleted).toEqual(['broken']))
  expect(db.rows[0]).toMatchObject({ status: 'FAILED', externalId: null })
})

test('a setup that fails is noted with its output, and not tried again right away', async () => {
  const failing = environment({ setupScript: 'echo no such package; exit 3' })
  await build(failing)
  expect(db.rows[0]).toMatchObject({ status: 'FAILED', externalId: null, log: 'no such package' })
  expect(db.rows[0]!.error).toContain('The setup script failed (exit 3)')
  expect(provider.destroyed).toHaveLength(1)
  await build(failing)
  expect(provider.create).toHaveBeenCalledTimes(1)
})

test('nothing is made for an environment without setup, on another OS, or with it turned off', async () => {
  await build(environment({ setupScript: '' }))
  await refreshSavedMachine(environment(), { ...machine, os: 'windows' }, null)
  db.prepareAhead = false
  await build()
  expect(provider.create).not.toHaveBeenCalled()
})

test('it gives way to a task that needs the room, and is made again later', async () => {
  const slow = environment({ setupScript: `until [ -f "${root}/go" ]; do sleep 0.05; done` })
  const building = build(slow)
  await vi.waitFor(() => expect(db.sandboxes.get(provider.create.mock.calls[0]?.[0].id)?.repoPath).toBeTruthy())
  expect(await releaseSpares('u', 'key')).toBe(true)
  writeFileSync(join(root, 'go'), '')
  await building
  // Not a failure: nothing keeps the next task from starting it again.
  expect(db.rows).toEqual([])
  expect(provider.log).toEqual([])
  expect(await releaseSpares('u', 'key')).toBe(false)
})

test('when it’s time to make it again', () => {
  const now = Date.now()
  const ago = (hours: number) => new Date(now - hours * 60 * 60_000)
  const row = { status: 'READY' as const, externalId: 'snap', setupHash: 'h', builtAt: ago(1), updatedAt: ago(1) }
  const due = (over: object = {}, edited = ago(100), hash = 'h') => needsBuild({ ...row, ...over }, { updatedAt: edited }, hash, now)
  expect(needsBuild(null, { updatedAt: ago(1) }, 'h', now)).toBe(true)
  expect(due()).toBe(false)
  expect(due({}, ago(0), 'other')).toBe(true)
  expect(due({ builtAt: ago(24 * 8) })).toBe(true)
  expect(due({ builtAt: null })).toBe(true)
  expect(due({ status: 'BUILDING' }, ago(0), 'other')).toBe(false)
  expect(due({ status: 'BUILDING', updatedAt: ago(2) }, ago(0), 'other')).toBe(true)
  expect(due({ status: 'FAILED', externalId: null })).toBe(false)
  expect(due({ status: 'FAILED', externalId: null }, ago(0))).toBe(true)
  expect(due({ status: 'FAILED', externalId: null, updatedAt: ago(7) })).toBe(true)
})
