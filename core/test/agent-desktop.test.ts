import { beforeEach, expect, test, vi } from 'vitest'
import { HttpError } from '../src/lib/http-error.ts'

const mocks = vi.hoisted(() => ({
  listener: null as ((sandboxId: string, data: unknown) => void) | null,
  notify: vi.fn(),
  call: vi.fn(),
}))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUniqueOrThrow: async () => ({ userId: 'user' }) } } }))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: vi.fn() }))
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox: mocks.call }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  notifyDaemon: mocks.notify,
  onDaemonEvent: (_event: string, listener: typeof mocks.listener) => void (mocks.listener = listener),
}))

const { serveAgentDesktops } = await import('../src/services/desktop-service.ts')

/** Starts of the desktop: each request also waits for its windows to be manageable. */
const execs = () =>
  mocks.call.mock.calls.filter(([, , method, params]) => method === 'exec' && (params as { command: string }).command.includes('Xvnc'))

beforeEach(() => {
  vi.clearAllMocks()
  serveAgentDesktops()
})

test('starts the desktop once for requests at the same time, and answers each', async () => {
  mocks.call.mockImplementation(async (_user, _sandbox, method) =>
    method === 'exec' ? { exitCode: 0, stdout: 'READY\n', stderr: '' } : { size: 1 },
  )
  mocks.listener!('box', { id: 'one' })
  mocks.listener!('box', { id: 'two' })
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(2))
  expect(execs()).toHaveLength(1)
  expect(execs()[0]!.slice(0, 2)).toEqual(['user', 'box'])
  expect(mocks.notify.mock.calls).toEqual([
    ['box', 'desktop.started', { id: 'one' }],
    ['box', 'desktop.started', { id: 'two' }],
  ])
})

test('says why it couldn’t', async () => {
  mocks.call.mockImplementation(async (_user, _sandbox, method) =>
    method === 'exec' ? { exitCode: 127, stdout: '', stderr: 'The desktop needs Debian.' } : { size: 1 },
  )
  mocks.listener!('box', { id: 'one' })
  await vi.waitFor(() =>
    expect(mocks.notify).toHaveBeenCalledWith('box', 'desktop.started', { id: 'one', error: 'The desktop needs Debian.' }),
  )
  mocks.call.mockRejectedValue(new HttpError(409, 'daemon_not_connected', 'The sandbox isn’t connected.'))
  mocks.listener!('box', { id: 'two' })
  await vi.waitFor(() =>
    expect(mocks.notify).toHaveBeenCalledWith('box', 'desktop.started', { id: 'two', error: 'The sandbox isn’t connected.' }),
  )
})

test('ignores a request that isn’t one', async () => {
  for (const data of [null, {}, { id: 5 }, { id: 'x'.repeat(65) }]) mocks.listener!('box', data)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(mocks.call).not.toHaveBeenCalled()
  expect(mocks.notify).not.toHaveBeenCalled()
})
