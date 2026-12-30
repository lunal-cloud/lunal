import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Environment, Sandbox } from '../src/generated/prisma/client.js'

/* An environment's scripts, run for real in a home folder of their own: what runs, what's skipped, and how an agent waits. */

let home = ''
const bash = (command: string, env: Record<string, string> = {}) =>
  new Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }>((resolve) => {
    const child = spawn('bash', ['-c', command], { env: { PATH: process.env.PATH, HOME: home, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (exitCode) => resolve({ exitCode, stdout, stderr, timedOut: false }))
  })
vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }))
vi.mock('../src/services/daemon-service.js', () => ({
  callSandbox: (_user: string, _sandbox: string, _method: string, input: { command: string; env?: Record<string, string> }) =>
    bash(input.command, input.env),
}))
vi.mock('../src/services/sandbox-setup.js', () => ({ markSetup: async () => {}, setupOf: () => ({}) }))
const { runEnvironmentScripts, scriptsSettled, scriptsUnderWay, startEnvironmentScripts, waitScript } =
  await import('../src/services/script-service.js')

let ids = 0
/** A sandbox core knows nothing of yet, on the same machine. */
const sandbox = () => ({ id: `s${++ids}`, repoPath: home, repos: [], setup: null }) as unknown as Sandbox
const environment = (setupScript: string, updateScript = '') =>
  ({
    userId: 'u',
    setupScript,
    updateScript,
    startScript: '',
    repoScripts: null,
    envVars: null,
    repoEnvVars: null,
  }) as unknown as Environment
const ran = () => (existsSync(join(home, 'ran')) ? readFileSync(join(home, 'ran'), 'utf8').trim().split('\n') : [])
const wait = () => spawnSync('sh', [join(home, '.lunal/setup/wait.sh')], { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' })

beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'lunal-scripts-'))))
afterEach(() => rmSync(home, { recursive: true, force: true }))

test('setup runs once on a machine, and a changed update runs without it', async () => {
  const phases: string[] = []
  const run = (env: Environment) => runEnvironmentScripts('u', sandbox(), env, async (phase) => phases.push(phase))
  await run(environment('echo setup >> ran', 'echo update >> ran'))
  expect(ran()).toEqual(['setup', 'update'])
  expect(phases).toEqual(['Running the setup script', 'Running the update script'])
  await run(environment('echo setup >> ran', 'echo update >> ran'))
  expect(ran()).toEqual(['setup', 'update'])
  await run(environment('echo setup >> ran', 'echo newer >> ran'))
  expect(ran()).toEqual(['setup', 'update', 'newer'])
  await run(environment('echo other >> ran', 'echo newer >> ran'))
  expect(ran()).toEqual(['setup', 'update', 'newer', 'other', 'newer'])
})

test('a failure is told with its output, and setup that worked isn’t run again after it', async () => {
  const run = (update: string) => runEnvironmentScripts('u', sandbox(), environment('echo setup >> ran', update), async () => {})
  await expect(run('echo went wrong >&2; exit 3')).rejects.toThrow(/update script failed \(exit 3\)[\s\S]*went wrong/)
  await run('echo update >> ran')
  expect(ran()).toEqual(['setup', 'update'])
})

test('an agent that starts meanwhile can wait for the end', async () => {
  const box = sandbox()
  const env = environment('while [ ! -f go ]; do sleep 0.05; done; echo installed')
  await startEnvironmentScripts('u', box, env)
  expect(scriptsUnderWay(box.id)).toBe(true)
  await vi.waitFor(() => expect(existsSync(join(home, '.lunal/setup/pid'))).toBe(true))
  // Still at it: the wait ends by itself, to be asked again.
  expect((await bash(waitScript(1))).exitCode).toBe(2)
  // A message that does wait joins them.
  const joined = runEnvironmentScripts('u', box, env, async () => {})
  writeFileSync(join(home, 'go'), '')
  await joined
  await scriptsSettled(box.id)
  expect(scriptsUnderWay(box.id)).toBe(false)
  expect(wait()).toMatchObject({ status: 0, stdout: 'Setup is done.\n' })
  expect(readFileSync(join(home, '.lunal/setup/output.log'), 'utf8')).toBe('installed\n')
})

test('the agent hears that they failed, and the next message tries again', async () => {
  const box = sandbox()
  await startEnvironmentScripts('u', box, environment('echo no such package; exit 1'))
  await scriptsSettled(box.id)
  const told = wait()
  expect(told.status).toBe(1)
  expect(told.stdout).toMatch(/Setup failed[\s\S]*no such package/)
  await startEnvironmentScripts('u', box, environment('echo setup >> ran'))
  await scriptsSettled(box.id)
  expect(ran()).toEqual(['setup'])
  expect(wait().status).toBe(0)
})

test('the wait gives up on scripts that stopped without a word', async () => {
  mkdirSync(join(home, '.lunal/setup'), { recursive: true })
  writeFileSync(join(home, '.lunal/setup/status'), 'running\n')
  const gone = await bash(waitScript(10, 1))
  expect(gone.exitCode).toBe(1)
  expect(gone.stdout).toContain('Setup stopped before it was done')
})
