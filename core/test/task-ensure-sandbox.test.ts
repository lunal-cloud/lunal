import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Sandbox, Task } from '../src/generated/prisma/client.js'

/*
 * A task deleted while its new sandbox is starting must not leak that VM.
 */

const db = vi.hoisted(() => ({ destroyed: [] as string[], created: 0 }))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    task: {
      update: vi.fn(async () => {
        throw new Error('An operation failed because it depends on one or more records that were required but not found.')
      }),
    },
    environment: { findUnique: vi.fn(async () => null) },
  },
}))
vi.mock('../src/services/sandbox-service.js', () => ({
  createSandbox: async () => {
    db.created++
    return { id: 'box-new' }
  },
  destroySandbox: async (_userId: string, id: string) => void db.destroyed.push(id),
  refreshSandbox: vi.fn(),
  checkSandboxKey: vi.fn(),
  toSandboxDto: vi.fn(),
}))
vi.mock('../src/services/daemon-gateway.js', () => ({ daemonStatus: () => ({ connected: false }), callDaemon: vi.fn() }))

const { ensureSandbox } = await import('../src/services/task-service.ts')

beforeEach(() => {
  db.destroyed = []
  db.created = 0
})

describe('ensureSandbox when the task disappears', () => {
  test('destroys the VM created for a task deleted meanwhile', async () => {
    const task = { id: 't1', sandboxId: null, sandbox: null, environmentId: null } as unknown as Task & { sandbox?: Sandbox | null }
    await expect(ensureSandbox('u1', task, async () => {})).rejects.toThrow('depends on one or more records')
    expect(db.created).toBe(1)
    expect(db.destroyed).toEqual(['box-new'])
  })
})
