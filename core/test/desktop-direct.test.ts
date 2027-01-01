import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  terminalPort: 47680 as number | null,
  browserUrl: vi.fn(async (): Promise<string | null> => null),
  link: vi.fn(async (..._args: unknown[]) => ({ path: '/desktop/token' })),
}))
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: { task: { findFirst: async () => ({ sandbox: { id: 'desktopbox1', status: 'RUNNING', os: null } }) } },
}))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: vi.fn() }))
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox: async () => ({ exitCode: 0, stdout: 'READY', stderr: '' }) }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  callDaemon: mocks.link,
  daemonStatus: () => ({ connected: true, terminalPort: mocks.terminalPort }),
  notifyDaemon: vi.fn(),
  onDaemonEvent: vi.fn(),
}))
vi.mock('../src/services/sandbox-service.ts', async (original) => ({
  daemonSocketUrl: (await original<typeof import('../src/services/sandbox-service.ts')>()).daemonSocketUrl,
  endSandboxScreen: vi.fn(),
  getSandboxScreen: vi.fn(),
  getSandboxBrowserUrl: mocks.browserUrl,
  sandboxToucher: vi.fn(),
}))

const { startDesktop } = await import('../src/services/desktop-service.ts')
const paramsOf = (url: string | undefined) => Object.fromEntries(new URL(url!).searchParams)

beforeEach(() => {
  mocks.terminalPort = 47680
  mocks.browserUrl.mockReset()
  mocks.link.mockClear()
})

test('streams straight from the sandbox where its provider has a URL for it, with the way through core kept', async () => {
  mocks.browserUrl.mockResolvedValue('https://47680-box.provider.example/base/?key=1')
  const { url, directUrl, echo } = await startDesktop('u', 't')
  expect(paramsOf(directUrl)).toMatchObject({
    host: '47680-box.provider.example',
    port: '443',
    encrypt: '1',
    path: 'base/desktop/token?key=1',
  })
  // The page itself is the same one, from our own origin.
  expect(new URL(directUrl!).origin).toBe(new URL(url).origin)
  expect(paramsOf(url)).not.toHaveProperty('host')
  expect(paramsOf(url).path).toMatch(/^_desktop\/.+\/websockify$/)
  // Where the two ways are timed: at the same place as the stream goes, each its own way.
  expect(echo!.direct).toBe('wss://47680-box.provider.example/base/desktop/echo?key=1')
  expect(echo!.lunal).toBe(`${new URL(url).origin.replace('http', 'ws')}/${paramsOf(url).path!.replace(/websockify$/, 'echo')}`)
})

test('goes through core when there’s no URL, no port, or a daemon that can’t', async () => {
  mocks.browserUrl.mockResolvedValue(null)
  expect(await startDesktop('u', 't')).not.toHaveProperty('directUrl')
  mocks.browserUrl.mockResolvedValue('https://box.example')
  mocks.link.mockRejectedValueOnce(new Error('Unknown method "desktop.link".'))
  expect(await startDesktop('u', 't')).not.toHaveProperty('directUrl')
  mocks.terminalPort = null
  expect(await startDesktop('u', 't')).not.toHaveProperty('directUrl')
})
