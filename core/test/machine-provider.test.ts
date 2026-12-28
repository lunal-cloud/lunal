import { beforeEach, expect, test, vi } from 'vitest'
import type { CreateSandboxInput } from '../src/sandbox/types.js'

const mocks = vi.hoisted(() => ({
  online: true,
  daemon: false,
  call: vi.fn(),
  rememberDeadline: vi.fn(),
  machine: { cpus: 8, memoryGB: 32 } as { cpus: number; memoryGB: number } | null,
}))
vi.mock('../src/lib/prisma.js', () => ({ prisma: { machine: { findUnique: async () => mocks.machine } } }))
vi.mock('../src/services/daemon-gateway.js', () => ({ daemonStatus: () => ({ connected: mocks.daemon }) }))
vi.mock('../src/services/machine-gateway.js', async (original) => {
  const real = await original<typeof import('../src/services/machine-gateway.js')>()
  return {
    ...real,
    isMachineOnline: () => mocks.online,
    rememberDeadline: mocks.rememberDeadline,
    callMachine: async (...args: unknown[]) => {
      if (!mocks.online) throw new real.MachineOfflineError()
      return mocks.call(...args)
    },
  }
})

const { machineProvider } = await import('../src/sandbox/providers/machine.js')
const { MachineJobError } = await import('../src/services/machine-gateway.js')
const { listProviders } = await import('../src/sandbox/registry.js')
const { withinLimits } = await import('../src/sandbox/types.js')

const credentials = { machineId: 'm1' }
const input = (extra: Partial<CreateSandboxInput> = {}): CreateSandboxInput => ({
  sandboxId: 's1',
  template: 'img:latest',
  timeoutMs: 600_000,
  labels: {},
  ...extra,
})
const jobs = () => mocks.call.mock.calls.map(([, name, params]) => ({ name, params }))

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(mocks, { online: true, daemon: false, machine: { cpus: 8, memoryGB: 32 } })
  mocks.call.mockResolvedValue({ externalId: 'lunal-s1', state: 'RUNNING' })
})

test('is listed first, pairs, pauses when idle and has no snapshots', () => {
  expect(listProviders()[0]).toMatchObject({
    id: 'machine',
    connect: 'pairing',
    fields: [],
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
  })
})

test('offline is an error of its own, never an ended sandbox', async () => {
  mocks.online = false
  for (const attempt of [
    machineProvider.getState(credentials, 'lunal-s1'),
    machineProvider.exec(credentials, 'lunal-s1', { command: 'true', timeoutMs: 1000 }),
    machineProvider.create(credentials, input()),
    machineProvider.preflight!(credentials),
    machineProvider.verify(credentials),
    machineProvider.keepAwake!(credentials, 'lunal-s1', 1000),
  ])
    await expect(attempt).rejects.toMatchObject({ kind: 'offline' })
  expect(machineProvider.online!(credentials)).toBe(false)
})

test('deleting on an offline machine succeeds: it’s cleaned up when it’s back', async () => {
  mocks.online = false
  await expect(machineProvider.destroy(credentials, 'lunal-s1')).resolves.toBeUndefined()
})

test('with the worker away but the daemon connected, the task goes on', async () => {
  Object.assign(mocks, { online: false, daemon: true })
  expect(await machineProvider.getState(credentials, 'lunal-s1')).toBe('RUNNING')
  await machineProvider.keepAwake!(credentials, 'lunal-s1', 90_000)
  expect(mocks.rememberDeadline).toHaveBeenCalledWith('m1', 'lunal-s1', 90_000)
})

test('a task’s container is stopped when idle, a short-lived one removed', async () => {
  await machineProvider.create(credentials, input({ pauseWhenIdle: true, size: 'medium', env: { A: '1' } }))
  await machineProvider.create(credentials, input())
  expect(jobs()[0]).toEqual({
    name: 'create',
    params: { sandboxId: 's1', image: 'img:latest', cpus: 4, memoryGB: 16, env: { A: '1' }, timeoutMs: 600_000, onIdle: 'stop' },
  })
  expect(jobs()[1]!.params.onIdle).toBe('remove')
})

test('a size is never more than the machine has', async () => {
  mocks.machine = { cpus: 1, memoryGB: 4 }
  await machineProvider.create(credentials, input())
  mocks.machine = { cpus: 8, memoryGB: 32 }
  await machineProvider.create(credentials, input({ size: 'xlarge' }))
  expect(jobs().map(({ params }) => [params.cpus, params.memoryGB])).toEqual([
    [1, 4],
    [8, 32],
  ])
})

test('a create that fails or times out leaves no container behind', async () => {
  mocks.call.mockRejectedValueOnce(new MachineJobError('timeout', 'slow'))
  await expect(machineProvider.create(credentials, input())).rejects.toMatchObject({ kind: 'timeout' })
  expect(jobs()[1]).toEqual({ name: 'destroy', params: { externalId: 'lunal-s1' } })
})

test('sizes past the machine are locked, and say it’s the machine', async () => {
  const sizes = withinLimits(machineProvider.info.sizes, await machineProvider.sizeLimits!(credentials))
  expect(sizes.map((size) => size.unavailable)).toEqual([undefined, undefined, undefined, undefined, 'Machine max 8 CPU / 32 GB'])
})

test('a container that’s gone has ended', async () => {
  mocks.call.mockResolvedValue({ state: 'TERMINATED' })
  expect(await machineProvider.getState(credentials, 'lunal-s1')).toBe('TERMINATED')
  mocks.call.mockRejectedValue(new MachineJobError('not_found', 'gone'))
  await expect(machineProvider.exec(credentials, 'lunal-s1', { command: 'true', timeoutMs: 1000 })).rejects.toMatchObject({
    kind: 'not_found',
  })
})
