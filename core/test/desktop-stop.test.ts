import { beforeEach, describe, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
  status: 'STOPPED' as string,
  os: null as string | null,
  taskSandbox: vi.fn(async () => ({ id: 's1' })),
  callSandbox: vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
  endSandboxScreen: vi.fn(async () => {}),
}))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    task: {
      findFirst: async () => ({ id: 't1', sandbox: { id: 's1', status: state.status, provider: 'fake', os: state.os } }),
    },
  },
}))
vi.mock('../src/services/task-service.js', () => ({ taskSandbox: (...args: unknown[]) => state.taskSandbox(...(args as [])) }))
vi.mock('../src/services/daemon-service.js', () => ({
  BINARY: 'lunal-daemon',
  INSTALL_DIR: '/d',
  callSandbox: (...args: unknown[]) => state.callSandbox(...(args as [])),
  prepareScreen: async () => {},
}))
vi.mock('../src/services/sandbox-service.js', () => ({
  daemonSocketUrl: (base: string) => base,
  endSandboxScreen: (...args: unknown[]) => state.endSandboxScreen(...(args as [])),
  getSandboxBrowserUrl: vi.fn(),
  getSandboxScreen: vi.fn(),
  sandboxToucher: vi.fn(),
}))
vi.mock('../src/services/daemon-gateway.js', () => ({
  callDaemon: vi.fn(),
  daemonStatus: () => ({ connected: false }),
  notifyDaemon: vi.fn(),
  onDaemonEvent: () => () => {},
}))

const { stopDesktop } = await import('../src/services/desktop-service.ts')

beforeEach(() => {
  state.status = 'STOPPED'
  state.os = null
  state.taskSandbox.mockClear()
  state.callSandbox.mockClear()
  state.endSandboxScreen.mockClear()
})

describe('stopDesktop', () => {
  test('does not wake or provision a sandbox when none is running', async () => {
    await stopDesktop('u1', 't1')
    expect(state.taskSandbox).not.toHaveBeenCalled()
    expect(state.callSandbox).not.toHaveBeenCalled()
  })

  test('stops the desktop on a running sandbox', async () => {
    state.status = 'RUNNING'
    await stopDesktop('u1', 't1')
    expect(state.taskSandbox).not.toHaveBeenCalled()
    expect(state.callSandbox).toHaveBeenCalled()
  })

  test('ends screen links on a paused own-screen sandbox without waking it', async () => {
    state.status = 'STOPPED'
    state.os = 'windows'
    await stopDesktop('u1', 't1')
    expect(state.taskSandbox).not.toHaveBeenCalled()
    expect(state.callSandbox).not.toHaveBeenCalled()
    expect(state.endSandboxScreen).toHaveBeenCalledWith('u1', 's1')
  })
})
