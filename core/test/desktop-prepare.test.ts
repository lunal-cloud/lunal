import { beforeEach, expect, test, vi } from 'vitest'

/* A desktop started while its page is open and it's off, and how it starts. */

const mocks = vi.hoisted(() => ({
  sandbox: { id: 'box1', status: 'RUNNING', os: null as string | null },
  connected: true,
  exec: vi.fn(async (..._args: unknown[]) => ({ exitCode: 0, stdout: 'READY\n', stderr: '' })),
  screen: vi.fn(async () => 'https://provider.example/screen'),
}))
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: { task: { findFirst: async () => ({ archivedAt: null, sandbox: { ...mocks.sandbox } }) } },
}))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: vi.fn() }))
vi.mock('../src/services/daemon-service.ts', () => ({
  callSandbox: async (...args: unknown[]) => (args[2] === 'exec' ? mocks.exec(...args) : { size: 1 }),
}))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  callDaemon: async () => ({ path: '/desktop/token' }),
  daemonStatus: () => ({ connected: mocks.connected, terminalPort: 47680 }),
  notifyDaemon: vi.fn(),
  onDaemonEvent: vi.fn(),
}))
vi.mock('../src/services/sandbox-service.ts', () => ({
  daemonSocketUrl: vi.fn(),
  endSandboxScreen: vi.fn(),
  getSandboxScreen: mocks.screen,
  getSandboxBrowserUrl: async () => null,
  sandboxToucher: vi.fn(),
}))
const { prepareDesktop, startDesktop } = await import('../src/services/desktop-service.ts')
const { VIEWER_PAGE, VIEWER_SHA256 } = await import('../src/services/desktop-viewer.ts')
const ahead = { prepareAhead: true }

beforeEach(() => {
  mocks.sandbox = { id: 'desktopbox2', status: 'RUNNING', os: null }
  mocks.connected = true
  mocks.exec.mockClear()
  mocks.screen.mockClear()
})

test('is started while its page is open, unless that’s turned off', async () => {
  expect(await prepareDesktop('u', 't', { prepareAhead: false })).toBeNull()
  expect(mocks.exec).not.toHaveBeenCalled()
  expect((await prepareDesktop('u', 't', ahead))?.url).toContain('/vnc.html?')
  expect(mocks.exec).toHaveBeenCalledTimes(1)
})

test('a sandbox that’s asleep is woken only by someone opening the page, and a Mac by nobody', async () => {
  mocks.connected = false
  expect(await prepareDesktop('u', 't', ahead)).toBeNull()
  expect(mocks.exec).not.toHaveBeenCalled()
  expect(await prepareDesktop('u', 't', ahead, { wake: true })).not.toBeNull()
  mocks.sandbox.os = 'macos'
  expect(await prepareDesktop('u', 't', ahead, { wake: true })).toBeNull()
  expect(mocks.screen).not.toHaveBeenCalled()
  mocks.connected = true
  expect(await prepareDesktop('u', 't', ahead)).toEqual({ url: 'https://provider.example/screen', hosted: true })
})

test('it starts at the size it’s shown at, in core’s copy of the viewer when that’s the one it has', async () => {
  mocks.exec.mockResolvedValueOnce({ exitCode: 0, stdout: `READY ${VIEWER_SHA256}\n`, stderr: '' })
  const { url } = await startDesktop('u', 't', { size: { width: 1100, height: 760 } })
  expect((mocks.exec.mock.calls[0]![3] as { command: string }).command).toContain('-geometry 1100x760')
  expect(new URL(url).pathname.endsWith(VIEWER_PAGE)).toBe(true)
})
