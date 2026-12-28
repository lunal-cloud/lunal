import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { workerCommand, type Box } from '../src/worker/command.js'
import { askWorker } from '../src/worker/lock.js'
import { FakeDocker } from './fake-docker.js'

let home: string
let dir: string
let fake: FakeDocker
let said: string[]
let server: Server
let sockets: WebSocketServer
let url: string
let pairs: unknown[]
let tokens: Set<string>
let commands: string[]
/** What's piped in. */
let code: string
/** Sends every request on to there. */
let redirect: string
let box: Box
let running: Promise<number>[]

const config = () => readFile(join(dir, 'config.json'), 'utf8').then(JSON.parse)
const saveConfig = async (token: string) => {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, 'config.json'), JSON.stringify({ url, machineId: 'm1', token, dockerId: 'engine-1' }), { mode: 0o600 })
}
const worker = (...argv: string[]) => workerCommand(argv, box)
/** Starts one that keeps running, and waits until it's connected. Gives its end, wrapped so awaiting this doesn't wait for it. */
const start = async (...argv: string[]) => {
  const ended = worker(...argv)
  running.push(ended)
  await vi.waitFor(async () => expect(await askWorker(dir, 'status')).toBe('connected'), 3000)
  return { ended }
}
const output = () => said.join('\n')

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lw-'))
  dir = join(home, '.lunal', 'worker')
  fake = new FakeDocker()
  said = []
  pairs = []
  commands = []
  code = '7KQ4M-X9TRD'
  redirect = ''
  running = []
  tokens = new Set(['m1.new'])
  server = createServer((req, res) => {
    if (redirect) return void res.writeHead(301, { location: redirect }).end()
    if (req.method === 'DELETE' && req.url === '/worker/token') {
      tokens.delete(req.headers.authorization?.slice(7) ?? '')
      return void res.writeHead(204).end()
    }
    if (req.url === '/worker/check') {
      return void res.writeHead(tokens.has(req.headers.authorization?.slice(7) ?? '') ? 204 : 401).end()
    }
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      pairs.push(JSON.parse(body))
      const ok = JSON.parse(body).code === '7KQ4M-X9TRD'
      res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify(
          ok
            ? { data: { machineId: 'm1', token: 'm1.new', name: 'box' } }
            : { error: { code: 'pairing_invalid', message: 'That code isn’t valid.' } },
        ),
      )
    })
  })
  sockets = new WebSocketServer({ server, path: '/api/worker' })
  sockets.on('connection', (socket) =>
    socket.on('message', (data) => {
      const message = JSON.parse(String(data))
      if (message.type !== 'hello') return
      if (!tokens.has(message.token)) return socket.close(4001, 'unknown machine')
      socket.send(JSON.stringify({ type: 'welcome', machineId: 'm1', image: 'img:latest', heartbeatMs: 15_000, remove: [], deadlines: {} }))
    }),
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  box = {
    home,
    user: 'me',
    env: { PATH: '/usr/bin:/opt/100% mine' },
    platform: 'linux',
    arch: 'x64',
    hostname: 'box',
    cpus: 8,
    memoryBytes: 31.2 * 1024 ** 3,
    docker: async (args, options) => (args[0] === 'version' ? { code: 0, stdout: 'linux\n', stderr: '' } : fake.run(args, options)),
    run: async (command, args) => {
      commands.push([command, ...args].join(' '))
      return { code: 0, stdout: '', stderr: '' }
    },
    ask: null,
    input: async () => `${code}\n`,
    say: (text) => said.push(text),
  }
})
afterEach(async () => {
  await askWorker(dir, 'stop')
  await Promise.all(running)
  for (const socket of sockets.clients) socket.terminate()
  sockets.close()
  server.close()
  await rm(home, { recursive: true, force: true })
})

test('connect pairs, saves the login for this user only, and stays connected until stopped', async () => {
  const { ended } = await start('connect', '--url', url)
  expect(pairs).toEqual([
    { code: '7KQ4M-X9TRD', machine: { hostname: 'box', cpus: 8, memoryGB: 32 }, version: expect.stringMatching(/^\d+\./) },
  ])
  expect(await config()).toEqual({ url, machineId: 'm1', token: 'm1.new', dockerId: 'engine-1' })
  expect((await stat(join(dir, 'config.json'))).mode & 0o777).toBe(0o600)
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
  expect(output()).not.toContain('m1.new')
  await askWorker(dir, 'stop')
  expect(await ended).toBe(0)
})

test('connect on a paired machine replaces its login in place, and takes over from its worker: the containers run on', async () => {
  tokens.add('m1.old')
  await saveConfig('m1.old')
  fake.add('a')
  const { ended } = await start('start')
  running.push(worker('connect', '--url', url))
  expect(await ended).toBe(0)
  await vi.waitFor(async () => expect(await askWorker(dir, 'status')).toBe('connected'), 3000)
  expect(pairs).toEqual([expect.objectContaining({ machineId: 'm1' })])
  expect((await config()).token).toBe('m1.new')
  expect(fake.containers.get('lunal-a')!.status).toBe('running')
})

test('a refused code on a paired machine keeps its login', async () => {
  tokens.add('m1.old')
  await saveConfig('m1.old')
  const { ended } = await start('start')
  code = 'WRONG-CODES'
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(await ended).toBe(0)
  expect(output()).toMatch(/isn’t valid[\s\S]*worker start/)
  expect((await config()).token).toBe('m1.old')
})

test('a machine set up as a service stays one when paired again', async () => {
  expect(await worker('connect', '--url', url, '--service')).toBe(0)
  commands = []
  expect(await worker('connect', '--url', url)).toBe(0)
  expect(commands).toContain('systemctl --user restart lunal-worker.service')
})

test('connect won’t pair again with another Docker than its containers are in', async () => {
  await saveConfig('m1.new')
  fake.engine = 'engine-2'
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(output()).toMatch(/DOCKER_HOST/)
  expect(pairs).toHaveLength(0)
})

test('connect asks for the code in a terminal, and never takes it as an argument', async () => {
  box.ask = async () => ' 7KQ4M-X9TRD '
  code = ''
  await start('connect', '--url', url)
  expect(pairs).toEqual([expect.objectContaining({ code: '7KQ4M-X9TRD' })])
  expect(await worker('connect', '7KQ4M-X9TRD', '--url', url)).toBe(1)
  expect(pairs).toHaveLength(1)
})

test('connect without a code says so', async () => {
  code = ''
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(output()).toMatch(/no pairing code/)
})

test('connect needs https, except for this computer', async () => {
  for (const plain of ['http://lunal.example.com', 'http://localhost.example.com', 'http://192.168.1.5:4000']) {
    said = []
    expect(await worker('connect', '--url', plain)).toBe(1)
    expect(output()).toMatch(/https:/)
  }
  expect(pairs).toHaveLength(0)
})

test('connect doesn’t follow a redirect, which the worker’s connection couldn’t', async () => {
  redirect = 'https://lunal.example.com/worker/pair'
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(output()).toContain('https://lunal.example.com')
  expect(existsSync(join(dir, 'config.json'))).toBe(false)
})

test('connect pairs again when Lunal no longer takes the saved login', async () => {
  await saveConfig('m1.old')
  await start('connect', '--url', url)
  expect((await config()).token).toBe('m1.new')
})

test('connect keeps the saved login when it can’t tell whether it works', async () => {
  await saveConfig('m1.old')
  await writeFile(join(dir, 'config.json'), JSON.stringify({ url: 'http://127.0.0.1:1', machineId: 'm1', token: 'm1.old' }))
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(pairs).toHaveLength(0)
  expect((await config()).token).toBe('m1.old')
})

test.each<[string, () => void, RegExp]>([
  ['macOS', () => (box.platform = 'darwin'), /Linux/],
  ['ARM', () => (box.arch = 'arm64'), /x64/],
  ['too little memory', () => (box.memoryBytes = 2 * 1024 ** 3), /4 GB/],
  [
    'no Docker',
    () => (box.docker = async () => Promise.reject(Object.assign(new Error('spawn docker ENOENT'), { code: 'unavailable' }))),
    /Install Docker/,
  ],
  [
    'no access to Docker',
    () =>
      (box.docker = async () => ({ code: 1, stdout: '', stderr: 'permission denied while trying to connect to the Docker daemon socket' })),
    /usermod -aG docker/,
  ],
  [
    'Docker stopped',
    () => (box.docker = async () => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' })),
    /start docker/,
  ],
])('connect says how to fix %s, and spends no code', async (_name, breakIt, message) => {
  breakIt()
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(output()).toMatch(message)
  expect(pairs).toHaveLength(0)
  expect(existsSync(join(dir, 'config.json'))).toBe(false)
})

test('a refused code shows core’s reason and saves nothing', async () => {
  code = 'WRONG-CODES'
  expect(await worker('connect', '--url', url)).toBe(1)
  expect(output()).toContain('That code isn’t valid.')
  expect(existsSync(join(dir, 'config.json'))).toBe(false)
})

test('with another Docker than it was paired with, it never connects: core would take every container for gone', async () => {
  await saveConfig('m1.new')
  fake.engine = 'engine-2'
  running.push(worker('start'))
  await vi.waitFor(() => expect(output()).toMatch(/DOCKER_HOST/), 3000)
  expect(await askWorker(dir, 'status')).toBe('connecting')
  expect(sockets.clients.size).toBe(0)
})

test('a machine Lunal turned away exits with 3, so the service stays stopped', async () => {
  await saveConfig('m1.old')
  fake.add('a')
  expect(await worker('start')).toBe(3)
  expect(output()).toMatch(/pair it again/i)
  // With keys in its variables, and nobody to manage it: stopped, but its work is kept.
  expect(fake.containers.get('lunal-a')!.status).toBe('exited')
})

test('only one worker runs on a machine', async () => {
  await saveConfig('m1.new')
  await start('start')
  expect(await worker('start')).toBe(1)
  expect(output()).toMatch(/already running/)
})

test('a worker that was killed doesn’t block the next one', async () => {
  await saveConfig('m1.new')
  await writeFile(join(dir, 'worker.sock'), '')
  await start('start')
})

test('status shows the pairing and the containers', async () => {
  expect(await worker('status')).toBe(1)
  expect(output()).toMatch(/isn’t paired/)
  await saveConfig('m1.new')
  fake.add('a')
  fake.add('b', 'exited')
  expect(await worker('status')).toBe(0)
  expect(output()).toContain(url)
  expect(output()).toMatch(/not running/)
  expect(output()).toMatch(/lunal-a\s+running[\s\S]*lunal-b\s+stopped/)
  expect(output()).not.toContain('m1.new')
})

test('remove deletes nothing without an answer', async () => {
  await saveConfig('m1.new')
  fake.add('a')
  expect(await worker('remove')).toBe(1)
  expect(output()).toMatch(/lunal-a[\s\S]*--yes/)
  box.ask = async () => 'n'
  expect(await worker('remove')).toBe(1)
  expect(fake.containers.size).toBe(1)
  expect(existsSync(join(dir, 'config.json'))).toBe(true)
  expect(commands).toEqual([])
})

test('remove stops the worker and deletes every Lunal container, an earlier pairing’s too, and the login', async () => {
  await saveConfig('m1.new')
  fake.add('a')
  fake.add('old', 'exited', { 'lunal.machine': 'm0' })
  const { ended } = await start('start')
  expect(await worker('remove', '--yes')).toBe(0)
  expect(await ended).toBe(0)
  expect(fake.containers.size).toBe(0)
  expect(existsSync(dir)).toBe(false)
  // A copy of the login is worth nothing.
  expect(tokens.has('m1.new')).toBe(false)
})

test('remove says so when Lunal couldn’t be told', async () => {
  await saveConfig('m1.new')
  await new Promise((resolve) => server.close(resolve))
  expect(await worker('remove', '--yes')).toBe(0)
  expect(output()).toMatch(/login still counts/)
  expect(existsSync(dir)).toBe(false)
})

test('remove works on a machine that lost its login', async () => {
  fake.add('a')
  expect(await worker('remove', '--yes')).toBe(0)
  expect(fake.containers.size).toBe(0)
})

test('--service installs this version, and a unit that starts it and gives up once turned away', async () => {
  expect(await worker('connect', '--url', url, '--service')).toBe(0)
  const unit = await readFile(join(home, '.config/systemd/user/lunal-worker.service'), 'utf8')
  expect(unit).toContain(`ExecStart="${process.execPath}" "${dir}/cli/node_modules/lunal-cli/dist/main.js" worker start\n`)
  expect(unit).toContain('RestartPreventExitStatus=3\n')
  expect(unit).toContain('Environment="PATH=/usr/bin:/opt/100%% mine"\n')
  expect(unit).not.toContain('m1.new')
  expect(commands.find((command) => command.startsWith('npm install'))).toMatch(/ --ignore-scripts .* lunal-cli@\d+\.\d+\.\d+/)
  expect(commands).toEqual(expect.arrayContaining(['systemctl --user restart lunal-worker.service', 'loginctl enable-linger me']))
})

test('remove takes the service away, and systemd’s record of it having failed', async () => {
  expect(await worker('connect', '--url', url, '--service')).toBe(0)
  commands = []
  const run = box.run
  // systemd's answer when the service hadn't failed.
  box.run = async (command, args) => {
    const result = await run(command, args)
    return args.includes('reset-failed') ? { code: 1, stdout: '', stderr: 'Unit lunal-worker.service not loaded.' } : result
  }
  expect(await worker('remove', '--yes')).toBe(0)
  expect(existsSync(join(home, '.config/systemd/user/lunal-worker.service'))).toBe(false)
  expect(commands).toEqual([
    'systemctl --user disable --now lunal-worker.service',
    'systemctl --user daemon-reload',
    'systemctl --user reset-failed lunal-worker.service',
  ])
})

test('--service without systemd says so before the code is spent', async () => {
  box.run = async () => ({ code: 1, stdout: '', stderr: 'Failed to connect to bus' })
  expect(await worker('connect', '--url', url, '--service')).toBe(1)
  expect(output()).toMatch(/systemd[\s\S]*without --service/)
  expect(pairs).toHaveLength(0)
})

test('--service says what to run when lingering is refused', async () => {
  const run = box.run
  box.run = async (command, args) => (command === 'loginctl' ? { code: 1, stdout: '', stderr: 'denied' } : run(command, args))
  expect(await worker('connect', '--url', url, '--service')).toBe(0)
  expect(output()).toMatch(/sudo loginctl enable-linger me/)
})

test.each([[[]], [['nope']], [['connect']], [['connect', '--url', 'ftp://x']], [['start', 'now']], [['start', '--what']]])(
  '%j is a usage error',
  async (argv) => {
    expect(await worker(...argv)).toBe(1)
    expect(pairs).toHaveLength(0)
    expect(output().length).toBeGreaterThan(0)
  },
)

test('--help shows the commands', async () => {
  expect(await worker('--help')).toBe(0)
  expect(output()).toMatch(/^Usage: lunal-cli worker/)
})
