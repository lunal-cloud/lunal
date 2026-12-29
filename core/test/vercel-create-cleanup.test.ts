import { beforeEach, describe, expect, test, vi } from 'vitest'

const sandbox = {
  name: 'lunal-s1',
  status: 'RUNNING',
  writeFiles: vi.fn(async () => {}),
  runCommand: vi.fn(async () => ({ exitCode: 1, stderr: async () => 'install failed' })),
  delete: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
}

vi.mock('@vercel/sandbox', () => ({
  APIError: class APIError extends Error {},
  Sandbox: { create: async () => sandbox },
  Snapshot: { get: async () => ({ regions: [] }) },
}))
vi.mock('../src/services/daemon-binary.js', () => ({ daemonManifest: async () => null }))
vi.mock('node:fs/promises', () => ({ readFile: async () => Buffer.from('daemon') }))

const { vercelProvider } = await import('../src/sandbox/providers/vercel.ts')

beforeEach(() => {
  sandbox.writeFiles.mockClear()
  sandbox.runCommand.mockClear()
  sandbox.delete.mockClear()
  sandbox.stop.mockClear()
})

describe('Vercel create cleanup', () => {
  test('deletes the VM when installing the daemon fails, instead of only stopping it', async () => {
    const credentials = { token: 't', teamId: 'team', projectId: 'proj' }
    const input = { sandboxId: 's1', env: {}, labels: {}, pauseWhenIdle: true, timeoutMs: 60_000 }
    await expect(vercelProvider.create(credentials as never, input)).rejects.toThrow('install failed')
    expect(sandbox.delete).toHaveBeenCalledTimes(1)
    expect(sandbox.stop).not.toHaveBeenCalled()
  })
})
