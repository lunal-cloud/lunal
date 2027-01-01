import { beforeEach, expect, test, vi } from 'vitest'

/* A Windows sandbox's screen: what it needs is downloaded as its daemon connects, then it's started, before anyone opens it. */

type Exec = { command: string; env?: Record<string, string> }
const mocks = vi.hoisted(() => ({
  os: 'windows' as string | null,
  exec: vi.fn(async (_sandbox: string, _method: string, _params: unknown) => ({ exitCode: 0, stdout: 'READY\n', stderr: '' })),
}))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUnique: async () => ({ os: mocks.os, userId: 'user' }) } } }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  callDaemon: mocks.exec,
  daemonStatus: () => ({ connected: true }),
  onDaemonEvent: vi.fn(),
  waitForDaemon: vi.fn(),
}))
vi.mock('../src/services/sandbox-service.ts', () => ({
  withSandboxAwake: (_user: string, _sandbox: string, _ms: number, call: () => unknown) => call(),
}))
const { prepareScreen, runScreen } = await import('../src/services/daemon-service.ts')
const { SCREEN_SETUP } = await import('../src/services/windows-screen.ts')
const { desktopAuthorization } = await import('../src/services/desktop-access.ts')
const calls = () => mocks.exec.mock.calls.map(([, , params]) => params as Exec)

beforeEach(() => {
  mocks.os = 'windows'
  mocks.exec.mockClear()
})

test('is started once what it needs is there, its password never in the command', async () => {
  await prepareScreen('box')
  expect(calls()).toHaveLength(2)
  expect(calls()[0]!.command).toBe(SCREEN_SETUP)
  const { command, env } = calls()[1]!
  expect(Object.values(env!)).toEqual([desktopAuthorization('box')])
  expect(command).not.toContain(desktopAuthorization('box'))
  expect(command).toContain('"$HOME/.lunal/bin/lunal-daemon.exe"')
})

test('isn’t started when that couldn’t be downloaded, or on another system', async () => {
  mocks.exec.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: '' })
  await prepareScreen('box')
  expect(calls()).toHaveLength(1)
  mocks.os = null
  await prepareScreen('box')
  expect(calls()).toHaveLength(1)
})

test('is started once for whoever asks at the same time', async () => {
  const [one, two] = await Promise.all([runScreen('user', 'box'), runScreen('user', 'box')])
  expect(one).toBe(two)
  expect(calls()).toHaveLength(1)
  await runScreen('user', 'box')
  expect(calls()).toHaveLength(2)
})
