import './bun-stub.ts'
import { expect, test, vi } from 'vitest'
import { Rpc } from '../src/rpc.ts'
import { DRIVERS, registerAgents } from '../src/agents/index.ts'

vi.mock('../src/login-path.ts', () => ({ withLoginPath: async () => {} }))
vi.mock('../src/agents/logins.ts', () => ({
  checkLogin: async () => {},
  expandHome: (value: string) => value,
  parseLogin: () => null,
  placeLogin: async () => 'kept',
}))

/*
 * The manager claims a run and its chat before the first await, so two starts
 * that arrive together can't overlap on one stateful driver.
 */

const fakeDriver = () => ({
  run: vi.fn(async () => ({ result: 'done' as const })),
  stop: vi.fn(),
  reply: vi.fn(),
  close: vi.fn(),
})

const params = (runId: string) => ({
  chatId: 'chat-1',
  runId,
  agent: 'claude-code',
  cwd: '/tmp',
  prompt: { access: 'full', parts: [{ kind: 'text', text: 'hi' }] },
})

const manager = () => {
  const driver = fakeDriver()
  DRIVERS['claude-code'] = () => driver
  const rpc = new Rpc()
  registerAgents(rpc)
  return { rpc, driver }
}

test('two starts on one chat cannot overlap', async () => {
  const { rpc } = manager()
  const [first, second] = await Promise.all([rpc.call('agent.start', params('run-1')), rpc.call('agent.start', params('run-2'))])
  expect(first).toEqual({ ok: true, result: { started: true } })
  expect(second).toEqual({ ok: false, error: { code: 'busy', message: 'This chat is still running.' } })
  await rpc.call('agent.close', { chatId: 'chat-1' })
})

test('a run that already started is refused', async () => {
  const { rpc } = manager()
  const [first, second] = await Promise.all([rpc.call('agent.start', params('run-3')), rpc.call('agent.start', params('run-3'))])
  expect(first).toEqual({ ok: true, result: { started: true } })
  expect(second).toEqual({ ok: false, error: { code: 'exists', message: 'That run already started.' } })
  await rpc.call('agent.close', { chatId: 'chat-1' })
})

test('a start that fails leaves no run or chat behind', async () => {
  DRIVERS['claude-code'] = () => {
    throw new Error('no agent')
  }
  const rpc = new Rpc()
  registerAgents(rpc)
  const failed = await rpc.call('agent.start', params('run-4'))
  expect(failed.ok).toBe(false)
  // The claim is given back: the same run and chat can be started again.
  DRIVERS['claude-code'] = () => fakeDriver()
  const started = await rpc.call('agent.start', params('run-4'))
  expect(started).toEqual({ ok: true, result: { started: true } })
  await rpc.call('agent.close', { chatId: 'chat-1' })
})
