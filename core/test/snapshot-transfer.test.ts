import { MAX_DAEMON_FILE_BYTES } from '@lunal/shared'
import { afterEach, expect, test, vi } from 'vitest'
import type { Sandbox, Task } from '../src/generated/prisma/client.ts'

const callSandbox = vi.fn()
const getObject = vi.fn()
const listKeys = vi.fn()
const deleteObjects = vi.fn()
const deletePrefix = vi.fn()
const presignPut = vi.fn()
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox }))
vi.mock('../src/services/github-service.ts', () => ({ getRepoAccess: vi.fn() }))
vi.mock('../src/services/repo-service.ts', () => ({
  quote: (path: string) => path,
  sandboxRepos: () => [{ path: '/repo', baseBranch: 'main' }],
}))
vi.mock('../src/lib/r2.ts', () => ({
  r2Enabled: true,
  getObject,
  presignPut,
  listKeys,
  deleteObjects,
  deletePrefix,
  presignGet: async () => 'unused',
}))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: {} }))

const { pruneSnapshots, restoreSnapshot, snapshotSandbox } = await import('../src/services/snapshot-service.ts')

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

test.each(['list', 'delete'])('reports the task and original failure when pruning cannot %s', async (operation) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const failure = new AggregateError(['object error'], 'R2 ' + operation + ' failed for task')
  if (operation === 'list') {
    listKeys.mockRejectedValueOnce(failure)
  } else {
    listKeys.mockResolvedValueOnce(['a/manifest.json', 'b/manifest.json', 'c/manifest.json'])
    deleteObjects.mockRejectedValueOnce(failure)
  }
  await expect(pruneSnapshots('user', 'task')).rejects.toBe(failure)
  expect(warn).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('prune'), 'task', failure.message)
})

test('a successful prune keeps the two newest snapshots and logs no warning', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  listKeys.mockResolvedValueOnce(['c/manifest.json', 'a/agent.tar.gz', 'b/manifest.json', 'a/manifest.json'])
  await pruneSnapshots('user', 'task')
  expect(deleteObjects).toHaveBeenCalledWith(['a/agent.tar.gz', 'a/manifest.json'])
  expect(warn).not.toHaveBeenCalled()
})

test('logs a failed cleanup without hiding the original snapshot failure', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const upload = new Error('upload failed')
  callSandbox
    .mockResolvedValueOnce({ exitCode: 0, stdout: '__LUNAL_SNAPSHOT__/tmp/save /home base commit - main' })
    .mockResolvedValueOnce({ exitCode: 0 })
  presignPut.mockRejectedValue(upload)
  deletePrefix.mockRejectedValueOnce(new Error('cleanup failed'))
  await expect(snapshotSandbox('user', { id: 'task' } as Task, { id: 'box', repoPath: '/repo' } as Sandbox)).rejects.toBe(upload)
  expect(deletePrefix).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('snapshot'), 'task', 'cleanup failed')
})

test('without curl, restore stops before sending an oversized snapshot to the daemon', async () => {
  callSandbox
    .mockResolvedValueOnce({ exitCode: 0, stdout: '__LUNAL_SNAPSHOT__/tmp/restore' })
    .mockResolvedValueOnce({ exitCode: 127 })
    .mockResolvedValue({ exitCode: 0, stdout: '' })
  getObject
    .mockResolvedValueOnce(Response.json({ version: 2, repos: [] }))
    .mockResolvedValueOnce(new Response(new Uint8Array(MAX_DAEMON_FILE_BYTES + 1)))

  await expect(restoreSnapshot('user', { id: 'task' } as Task, 'box', 'snapshot')).rejects.toMatchObject({
    status: 422,
    code: 'snapshot_too_large',
  })
  expect(callSandbox.mock.calls.map(([, , method]) => method)).not.toContain('fs.write')
})
