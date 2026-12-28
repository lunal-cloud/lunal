import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ call: vi.fn(async () => ({ externalId: 'lunal-s1' })), row: {} as Record<string, unknown> }))
const db = vi.hoisted(() => ({}) as Record<string, any>)
vi.mock('../src/lib/prisma.js', () => ({ prisma: db }))
vi.mock('../src/services/machine-gateway.js', async (original) => ({
  ...(await original<object>()),
  isMachineOnline: () => true,
  callMachine: mocks.call,
}))
const { sealCredentials } = await import('../src/services/credential-service.js')
const { createSandbox } = await import('../src/services/sandbox-service.js')

test('a task saved with a bigger size still starts on a machine paired again on a smaller box', async () => {
  const credential = {
    id: 'c1',
    userId: 'u1',
    provider: 'machine',
    status: 'VALID',
    updatedAt: new Date(),
    secret: sealCredentials('u1', 'machine', { machineId: 'm1' }),
  }
  Object.assign(db, {
    providerCredential: { findFirst: async () => credential },
    machine: { findUnique: async () => ({ cpus: 4, memoryGB: 16 }) },
    user: { findUniqueOrThrow: async () => ({ sandboxIdleMinutes: 15 }) },
    sandbox: {
      count: async () => 0,
      create: async ({ data }: any) => Object.assign(mocks.row, data, { id: 's1' }),
      updateMany: async () => ({ count: 1 }),
      update: async () => mocks.row,
      findUniqueOrThrow: async () => mocks.row,
    },
  })
  await createSandbox('u1', { credentialId: 'c1', size: 'large', pauseWhenIdle: true })
  expect(mocks.call).toHaveBeenCalledWith('m1', 'create', expect.objectContaining({ cpus: 4, memoryGB: 16 }), expect.any(Number))
})
