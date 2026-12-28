import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Deadlines } from '../src/worker/deadlines.js'
import { Docker } from '../src/worker/docker.js'
import { Runner } from '../src/worker/runner.js'
import { FakeDocker } from './fake-docker.js'

const MINUTE = 60_000
let dir: string
let fake: FakeDocker
let now: number
let runner: Runner
const create = (sandboxId = 'a', extra = {}) => ({
  sandboxId,
  image: 'img:latest',
  cpus: 1,
  memoryGB: 4,
  env: {},
  timeoutMs: 10 * MINUTE,
  onIdle: 'stop',
  ...extra,
})
const start = (anyImage = true) =>
  new Runner(
    new Docker(fake.run, dir, 'm1'),
    new Deadlines(join(dir, 'state.json')),
    () => now,
    () => {},
    anyImage,
  )
const status = (id: string) => fake.containers.get(`lunal-${id}`)?.status

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lunal-runner-test-'))
  fake = new FakeDocker()
  now = Date.now()
  runner = start()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test('creates once: asked again, it’s the same container', async () => {
  expect(await runner.run('create', create())).toEqual({ externalId: 'lunal-a' })
  expect(await runner.run('create', create())).toEqual({ externalId: 'lunal-a' })
  expect(fake.of('run')).toHaveLength(1)
})

test('a destroy sent while it’s being created runs after, and leaves nothing', async () => {
  let release = () => {}
  const downloading = new Promise<void>((resolve) => (release = resolve))
  fake.before = async (args) => void (args[0] === 'pull' && (await downloading))
  const creating = runner.run('create', create())
  const destroying = runner.run('destroy', { externalId: 'lunal-a' })
  release()
  await Promise.all([creating, destroying])
  expect(fake.containers.size).toBe(0)
})

test('running a command wakes a stopped container', async () => {
  const externalId = fake.add('a', 'exited')
  expect(await runner.run('exec', { externalId, command: 'ls', timeoutMs: 1000 })).toMatchObject({ exitCode: 0 })
  expect(status('a')).toBe('running')
})

test('a long command doesn’t hold up keeping it awake', async () => {
  const externalId = fake.add('a')
  let release = () => {}
  const long = new Promise<void>((resolve) => (release = resolve))
  fake.before = async (args) => void (args[0] === 'exec' && (await long))
  const running = runner.run('exec', { externalId, command: 'sleep', timeoutMs: 60_000 })
  await runner.run('keepAwake', { externalId, timeoutMs: MINUTE })
  release()
  await running
})

test('stops an idle container once its time is up, and wakes it on use', async () => {
  await runner.connected('img:latest', [], {})
  await runner.run('create', create())
  now += 9 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('running')
  now += 2 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('exited')
  expect(await runner.run('state', { externalId: 'lunal-a' })).toEqual({ state: 'STOPPED' })
  await runner.run('keepAwake', { externalId: 'lunal-a', timeoutMs: 10 * MINUTE })
  expect(status('a')).toBe('running')
})

test('removes a short-lived one instead', async () => {
  await runner.connected('img:latest', [], {})
  await runner.run('create', create('a', { onIdle: 'remove' }))
  now += 11 * MINUTE
  await runner.tick()
  expect(fake.containers.size).toBe(0)
})

test('stops nothing while core is away, nor for five minutes after', async () => {
  await runner.connected('img:latest', [], {})
  await runner.run('create', create())
  runner.disconnected()
  now += 60 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('running')
  await runner.connected('img:latest', [], {})
  now += 4 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('running')
  now += 2 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('exited')
})

test('deadlines outlive the worker', async () => {
  await runner.run('create', create())
  runner = start()
  await runner.connected('img:latest', [], {})
  now += 11 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('exited')
})

test('a running container whose deadline was lost gets an hour', async () => {
  fake.add('a')
  await runner.connected('img:latest', [], {})
  now += 59 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('running')
  now += 2 * MINUTE
  await runner.tick()
  expect(status('a')).toBe('exited')
})

test('used just as its time runs out, it ends up running', async () => {
  await runner.connected('img:latest', [], {})
  await runner.run('create', create())
  now += 11 * MINUTE
  await Promise.all([runner.tick(), runner.run('keepAwake', { externalId: 'lunal-a', timeoutMs: 10 * MINUTE })])
  expect(status('a')).toBe('running')
  await runner.tick()
  expect(status('a')).toBe('running')
})

test('on connecting: removes what ended, and takes deadlines set meanwhile', async () => {
  for (const id of ['ended', 'kept']) fake.add(id)
  await runner.connected('img:latest', ['ended'], { 'lunal-kept': 20 * MINUTE })
  expect([...fake.containers.keys()]).toEqual(['lunal-kept'])
  now += 19 * MINUTE
  await runner.tick()
  expect(status('kept')).toBe('running')
  now += 2 * MINUTE
  await runner.tick()
  expect(status('kept')).toBe('exited')
})

test('a failed download uses the image it has, and without one says why', async () => {
  fake.pullFails = true
  await expect(runner.run('create', create())).rejects.toMatchObject({
    code: 'unavailable',
    message: expect.stringContaining('no route to host'),
  })
  fake.images.set('img:latest', 'sha256:old')
  await expect(runner.run('create', create())).resolves.toEqual({ externalId: 'lunal-a' })
})

test('refreshes the image daily, and drops the one it replaced', async () => {
  fake.images.set('img:latest', 'sha256:old')
  await runner.connected('img:latest', [], {})
  await runner.idle()
  expect(fake.pulls).toBe(1)
  expect(fake.calls.map(({ args }) => args.join(' '))).toContain('image rm sha256:old')
  await runner.tick()
  await runner.idle()
  expect(fake.pulls).toBe(1)
  now += 25 * 60 * MINUTE
  await runner.tick()
  await runner.idle()
  expect(fake.pulls).toBe(2)
})

test('refuses anything that isn’t a job', async () => {
  await expect(runner.run('shell', { command: 'id' })).rejects.toMatchObject({ code: 'invalid_request' })
  expect(fake.calls).toEqual([])
})

test('a container asked for before the connection dropped isn’t left behind: core has given up on it', async () => {
  let download = () => {}
  fake.before = (args) => (args[0] === 'pull' ? new Promise((resolve) => (download = resolve)) : Promise.resolve())
  await runner.connected('img:latest', [], {})
  const made = runner.run('create', create())
  runner.disconnected()
  await runner.connected('img:latest', [], {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  download()
  await expect(made).rejects.toMatchObject({ code: 'unavailable' })
  expect(fake.containers.size).toBe(0)
})

test('nor one that was starting when it dropped', async () => {
  fake.images.set('img:latest', 'sha256:0')
  fake.before = async (args) => {
    if (args[0] === 'run') runner.disconnected()
  }
  await expect(runner.run('create', create())).rejects.toMatchObject({ code: 'unavailable' })
  expect(fake.containers.size).toBe(0)
})

test('runs only Lunal’s own image, unless the user allowed others', async () => {
  runner = start(false)
  fake.images.set('other:latest', 'sha256:other')
  await runner.connected('img:latest', [], {})
  await expect(runner.run('create', create('a', { image: 'other:latest' }))).rejects.toMatchObject({
    code: 'invalid_request',
    message: expect.stringContaining('--any-image'),
  })
  expect(fake.containers.size).toBe(0)
  await runner.run('create', create('b'))
  await start(true).run('create', create('c', { image: 'other:latest' }))
  expect([...fake.containers.keys()]).toEqual(['lunal-b', 'lunal-c'])
})
