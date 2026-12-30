import { beforeEach, expect, test, vi } from 'vitest'

/* A Windows sandbox's desktop: its own screen as video where that runs, else its provider's viewer. */

const mocks = vi.hoisted(() => ({
  os: 'windows',
  exec: vi.fn(async (..._args: unknown[]) => ({ exitCode: 0, stdout: 'READY\n', stderr: '' })),
  prepare: vi.fn(async () => {}),
  browserUrl: vi.fn(async (): Promise<string | null> => null),
  end: vi.fn(async () => {}),
}))
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: { task: { findFirst: async () => ({ sandbox: { id: 'winbox1', status: 'RUNNING', os: mocks.os } }) } },
}))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: vi.fn() }))
vi.mock('../src/services/daemon-service.ts', () => ({
  callSandbox: (...args: unknown[]) => mocks.exec(...args),
  runScreen: (...args: unknown[]) => mocks.exec(...args),
  prepareScreen: mocks.prepare,
}))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  callDaemon: async () => ({ path: '/desktop/token' }),
  daemonStatus: () => ({ connected: true, terminalPort: 47680 }),
  notifyDaemon: vi.fn(),
  onDaemonEvent: vi.fn(),
  disconnectDaemon: vi.fn(),
}))
vi.mock('../src/services/sandbox-service.ts', async (original) => ({
  daemonSocketUrl: (await original<typeof import('../src/services/sandbox-service.ts')>()).daemonSocketUrl,
  getSandboxBrowserUrl: mocks.browserUrl,
  getSandboxScreen: async () => 'https://provider.example/screen',
  endSandboxScreen: mocks.end,
}))
const { readyScreen, startDesktop, stopDesktop } = await import('../src/services/desktop-service.ts')
const { DESKTOP_PORT } = await import('../src/services/desktop-access.ts')

const PROVIDERS = { url: 'https://provider.example/screen', hosted: true }
beforeEach(() => {
  mocks.os = 'windows'
  vi.clearAllMocks()
})

test('is streamed by Lunal', async () => {
  const session = await startDesktop('u', 't', { video: true })
  expect(session).toEqual({ url: expect.stringMatching(new RegExp(`winbox1-${DESKTOP_PORT}-.+/_desktop/.+/$`)) })
  expect(mocks.exec).toHaveBeenCalledWith('u', 'winbox1')
})

test('comes straight from the sandbox where there’s a way, with the one through Lunal kept', async () => {
  mocks.browserUrl.mockResolvedValue('https://47680-box.example')
  const { url, directUrl } = await startDesktop('u', 't', { video: true })
  mocks.browserUrl.mockResolvedValue(null)
  const [page, query] = directUrl!.split('?')
  expect(page).toBe(url)
  expect(new URLSearchParams(query).get('direct')).toBe('wss://47680-box.example/desktop/token')
})

test('comes from its provider while Lunal’s can’t run, which is then made ready', async () => {
  mocks.exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'WAIT\n', stderr: '' })
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual(PROVIDERS)
  mocks.exec.mockRejectedValueOnce(new Error('timed out'))
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual(PROVIDERS)
  expect(mocks.prepare).toHaveBeenCalledTimes(2)
})

test('is in its provider’s viewer only until what it needs has downloaded', async () => {
  mocks.exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'WAIT downloading\n', stderr: '' })
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual({ ...PROVIDERS, soon: true })
  mocks.exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'WAIT downloading\n', stderr: '' })
  await expect(readyScreen('u', 't')).resolves.toBeNull()
  await expect(readyScreen('u', 't')).resolves.toEqual({ url: expect.stringContaining('/_desktop/') })
})

test('comes from its provider for a phone or an older browser, and on macOS', async () => {
  await expect(startDesktop('u', 't')).resolves.toEqual(PROVIDERS)
  mocks.os = 'macos'
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual(PROVIDERS)
  expect(mocks.exec).not.toHaveBeenCalled()
})

test('disconnecting ends both', async () => {
  await stopDesktop('u', 't')
  expect(mocks.exec).toHaveBeenCalledOnce()
  expect(mocks.end).toHaveBeenCalledOnce()
})
