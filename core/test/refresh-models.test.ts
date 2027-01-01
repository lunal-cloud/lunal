import { beforeEach, describe, expect, test, vi } from 'vitest'

/*
 * Listing keys fills an empty model picker. A provider catalog does that from
 * the outside. A key with no catalog of its own (or one that comes back empty)
 * has to be asked: the agent, in a short-lived sandbox, before any task.
 */

const discoverModels = vi.fn(async () => {})
const updateMany = vi.fn(async () => ({ count: 1 }))

vi.mock('../src/generated/prisma/client.js', () => ({ Prisma: { DbNull: null } }))
vi.mock('../src/lib/prisma.js', () => ({ prisma: { providerCredential: { updateMany } } }))
vi.mock('../src/lib/crypto.js', () => ({ encrypt: (value: string) => value, decrypt: (value: string) => value }))
vi.mock('../src/sandbox/registry.js', () => ({ getProvider: () => undefined }))
vi.mock('../src/agents/registry.js', () => ({
  getAgent: (id: string) =>
    ({
      copilot: { info: { id: 'copilot' }, runtime: { kind: 'copilot' } },
      gemini: { info: { id: 'gemini' }, runtime: { kind: 'gemini' }, models: async () => null },
      qwen: {
        info: { id: 'qwen' },
        runtime: { kind: 'qwen' },
        models: async () => [{ id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus' }],
      },
    })[id],
}))
vi.mock('../src/services/model-discovery.js', () => ({
  discoverModels: (...args: unknown[]) => discoverModels(...args),
}))

const credential = (provider: string) =>
  ({ id: `k-${provider}`, userId: 'u1', kind: 'AGENT', status: 'VALID', provider, models: null, secret: '{"apiKey":"k"}' }) as never

const load = async () => {
  vi.resetModules()
  return import('../src/services/credential-service.ts')
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('refreshStaleModels', () => {
  test('asks the agent when the key has no models() of its own', async () => {
    const { refreshStaleModels } = await load()
    refreshStaleModels([credential('copilot')])
    await vi.waitFor(() => expect(discoverModels).toHaveBeenCalledTimes(1))
    expect(discoverModels).toHaveBeenCalledWith(expect.objectContaining({ id: 'k-copilot', provider: 'copilot' }), { force: false })
    expect(updateMany).not.toHaveBeenCalled()
  })

  test('asks the agent when its provider list comes back empty', async () => {
    const { refreshStaleModels } = await load()
    refreshStaleModels([credential('gemini')])
    await vi.waitFor(() => expect(discoverModels).toHaveBeenCalledTimes(1))
    expect(updateMany).not.toHaveBeenCalled()
  })

  test('keeps a provider list and does not start a sandbox', async () => {
    const { refreshStaleModels } = await load()
    refreshStaleModels([credential('qwen')])
    await vi.waitFor(() => expect(updateMany).toHaveBeenCalledTimes(1))
    expect(discoverModels).not.toHaveBeenCalled()
  })
})
