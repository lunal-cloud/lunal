import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Docker, dockerCommand } from '../src/worker/docker.js'
import { FakeDocker } from './fake-docker.js'

let dir: string
let fake: FakeDocker
let docker: Docker
const spec = { sandboxId: 'a', image: 'img:latest', cpus: 2, memoryGB: 8, env: {}, onIdle: 'stop' as const }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lunal-docker-test-'))
  fake = new FakeDocker()
  docker = new Docker(fake.run, dir, 'm1')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test('a container gets its limits and labels, and nothing of the machine', async () => {
  await docker.create({ ...spec, env: { TOKEN: 'hush' } })
  const { args, env } = fake.of('run')[0]!
  const text = args.join(' ')
  for (const part of [
    '--init',
    '--name lunal-a',
    '--cpus 2',
    '--memory 8g',
    '--label lunal.worker=1',
    '--label lunal.machine=m1',
    '--label lunal.sandbox=a',
    '--label lunal.on-idle=stop',
    '--memory-swap 8g',
    '--pids-limit 4096',
    '--cap-drop NET_RAW',
    '--network lunal-worker',
  ])
    expect(text).toContain(part)
  expect(args.slice(-2)).toEqual(['img:latest', 'infinity'])
  for (const never of ['--privileged', '-v', '--volume', '--mount', '--restart', 'docker.sock', 'hush']) expect(text).not.toContain(never)
  expect(env).toEqual(['TOKEN=hush'])
})

const base64 = (text: string) => Buffer.from(text).toString('base64')

test('variables go in by a private file, gone afterwards: one with line breaks encoded', async () => {
  await docker.create({ ...spec, env: { PATH: '/x', OPENSSL_CONF: '/evil', KEY: 'two\nlines\n' } })
  const [run] = fake.of('run')
  expect(run!.env).toEqual(['PATH=/x', 'OPENSSL_CONF=/evil', `LUNAL_ENV64_KEY=${base64('two\nlines\n')}`])
  expect(run!.mode).toBe(0o600)
  expect(await readdir(dir)).toEqual([])
  await expect(docker.create({ ...spec, sandboxId: 'b', env: { BIG: 'x'.repeat(70_000) } })).rejects.toMatchObject({
    code: 'invalid_request',
  })
})

test('the containers’ network keeps them from each other, and is made once', async () => {
  await docker.create(spec)
  await docker.create({ ...spec, sandboxId: 'b' })
  const made = fake.of('network').filter(({ args }) => args[1] === 'create')
  expect(made).toHaveLength(1)
  expect(made[0]!.args.join(' ')).toContain('--opt com.docker.network.bridge.enable_icc=false')
})

test('someone else’s network of that name isn’t used', async () => {
  fake.networks.set('lunal-worker', [])
  await expect(docker.create(spec)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('network rm') })
  expect(fake.containers.size).toBe(0)
})

test('only containers of this machine are touched', async () => {
  const other = fake.add('theirs', 'running', { 'lunal.machine': 'm2' })
  expect(await docker.state(other)).toBe('TERMINATED')
  await docker.remove(other)
  expect(fake.containers.has(other)).toBe(true)
  await expect(docker.exec({ externalId: other, command: 'ls', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'not_found' })
  await expect(docker.start(other)).rejects.toMatchObject({ code: 'not_found' })
  expect(fake.of('exec')).toEqual([])
})

test('another Docker than the one it was paired with is never “gone”: its containers are elsewhere', async () => {
  docker = new Docker(fake.run, dir, 'm1', 'engine-1')
  expect(await docker.state('lunal-a')).toBe('TERMINATED')
  fake.engine = 'engine-2'
  await expect(docker.state('lunal-a')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/DOCKER_HOST/) })
  await expect(docker.list()).rejects.toMatchObject({ code: 'unavailable' })
  await expect(docker.remove('lunal-a')).rejects.toMatchObject({ code: 'unavailable' })
})

test('Docker being down is never “gone”', async () => {
  const name = fake.add('a')
  fake.down = true
  await expect(docker.state(name)).rejects.toMatchObject({ code: 'unavailable' })
  await expect(docker.remove(name)).rejects.toMatchObject({ code: 'unavailable' })
})

test('says each container’s state', async () => {
  expect(await docker.state(fake.add('a', 'running'))).toBe('RUNNING')
  expect(await docker.state(fake.add('b', 'exited'))).toBe('STOPPED')
  expect(await docker.state(fake.add('c', 'created'))).toBe('STOPPED')
  expect(await docker.state('lunal-none')).toBe('TERMINATED')
})

test('runs a command in the container, with its time limit and variables', async () => {
  const name = fake.add('a')
  fake.exec = () => ({ code: 127, stdout: 'out', stderr: 'err' })
  const result = await docker.exec({ externalId: name, command: 'echo "$X"', cwd: '/work', env: { X: 'hush' }, timeoutMs: 1500 })
  expect(result).toEqual({ exitCode: 127, stdout: 'out', stderr: 'err' })
  const { args, env } = fake.of('exec')[0]!
  expect(args).toEqual([
    ...['exec', '-w', '/work', '--env-file', expect.any(String), name],
    ...['timeout', '-k', '5', '2', 'bash', '-lc', expect.stringMatching(/\necho "\$X"$/)],
  ])
  expect(args.join(' ')).not.toContain('hush')
  expect(env).toEqual([`LUNAL_ENV64_X=${base64('hush')}`])
})

test('a command finds its variables as they were, over the container’s own', async () => {
  const name = fake.add('a')
  const env = { MESSAGE: 'One\n\n"$two" `x`\\ é\n\n', EMPTY: '', PATH: '/nowhere', OLD: 'new' }
  await docker.exec({
    externalId: name,
    command: 'printf "%s|" "$MESSAGE" "$EMPTY" "$PATH" "$OLD" "${!LUNAL_ENV64_@}"',
    env,
    timeoutMs: 1000,
  })
  const [call] = fake.of('exec')
  const set = Object.fromEntries(call!.env.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
  // The real bash, given what Docker would give it.
  const { stdout } = await promisify(execFile)('bash', ['-c', call!.args.at(-1)!], { env: { PATH: process.env.PATH, OLD: 'old', ...set } })
  expect(stdout).toBe(`${env.MESSAGE}||/nowhere|new|`)
})

test('stops every running container of this machine, and only those', async () => {
  fake.add('a')
  fake.add('b', 'exited')
  fake.add('theirs', 'running', { 'lunal.machine': 'm2' })
  expect(await docker.stopAll()).toBe(1)
  expect([...fake.containers.values()].map(({ status }) => status)).toEqual(['exited', 'exited', 'running'])
})

test('a container that won’t start isn’t left half made', async () => {
  fake.before = async (args) => {
    if (args[0] === 'run') fake.add('a', 'created')
  }
  const run = fake.run
  docker = new Docker(
    async (args, options) =>
      args[0] === 'run' ? (await run(args, options), { code: 125, stdout: '', stderr: 'no space left' }) : run(args, options),
    dir,
    'm1',
  )
  await expect(docker.create(spec)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('no space left') })
  expect(fake.containers.size).toBe(0)
})

/** The real runner, on a script standing in for docker. */
const script = async (body: string) => {
  const file = join(dir, 'docker')
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  await chmod(file, 0o755)
  return dockerCommand(file)
}

test('output past 1 MB is cut, not kept in memory', async () => {
  const run = await script('head -c 3000000 /dev/zero | tr "\\0" x; exit 3')
  const { code, stdout } = await run(['x'])
  expect(code).toBe(3)
  expect(stdout.length).toBeGreaterThan(1024 * 1024 - 1)
  expect(stdout.length).toBeLessThan(1024 * 1024 + 100)
  expect(stdout).toContain('[output truncated')
})

test('a command that hangs is ended', async () => {
  const run = await script('exec sleep 30')
  await expect(run(['x'], { timeoutMs: 100 })).rejects.toMatchObject({ code: 'timeout' })
})

test('without Docker installed, says so', async () => {
  await expect(dockerCommand(join(dir, 'nothing'))(['x'])).rejects.toMatchObject({ code: 'unavailable' })
})
