import { beforeEach, expect, test, vi } from 'vitest'
import type { AgentEvent } from '@lunal/shared'
import { readAgentEvent } from '../src/lib/agent-events.ts'

const mocks = vi.hoisted(() => ({
  onEvent: undefined as undefined | ((event: string, data: unknown) => void),
  replay: vi.fn(async (): Promise<unknown> => ({ events: [], ended: false })),
}))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { taskMessage: { update: async () => ({}) }, taskChat: { update: async () => ({}) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox: vi.fn(), ensureDaemon: vi.fn() }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  callDaemon: mocks.replay,
  followDaemon: (_id: string, listeners: { onEvent: typeof mocks.onEvent }) => {
    mocks.onEvent = listeners.onEvent
    return () => {}
  },
  notifyDaemon: vi.fn(),
  waitForDaemon: async () => true,
}))
vi.mock('../src/services/sandbox-service.ts', () => ({ holdSandbox: async () => null }))
vi.mock('../src/services/sandbox-vars.ts', () => ({ liveSharedVars: vi.fn() }))
vi.mock('../src/services/sandbox-setup.ts', () => ({ markSetup: vi.fn(), setupKey: vi.fn(), setupOf: vi.fn() }))
vi.mock('../src/services/credential-service.ts', () => ({ keepRefreshedLogin: async () => {} }))
const { liveRunForChat, resumeAgentRun } = await import('../src/services/agent-run-service.ts')

const at = 1
const numbered = (seq: number, event: object) => ({ chatId: 'chat', seq, event: { runId: 'run', at, ...event } })

test.each([
  null,
  undefined,
  'text',
  7,
  [],
  {},
  { event: null },
  { seq: 1, event: null },
  { seq: 'one', event: { runId: 'run', type: 'usage' } },
])('%j isn’t an agent event', (data) => expect(readAgentEvent(data)).toBeNull())

test.each([
  { type: 'from-the-future' },
  { type: '__proto__' },
  { type: 'step.open', stepId: 's', body: null },
  { type: 'step.open', stepId: 's', body: { kind: 'reply' } },
  { type: 'step.open', stepId: 's', body: { kind: 'reply', text: 7 } },
  { type: 'step.update', stepId: 's', body: { kind: 'reply', text: null } },
  { type: 'step.stream', stepId: 's', field: 'text' },
  { type: 'request.open' },
  { type: 'request.open', request: { id: 'r', kind: 'choice', question: '?', options: null } },
  { type: 'limits', limits: {} },
  { type: 'models', models: 'all' },
  { type: 'run.end', result: 'exploded' },
  { type: 'run.end', result: 'failed', error: { message: 'no' } },
])('$type is passed over when malformed, but still counts', (event) => {
  expect(readAgentEvent(numbered(3, event))).toEqual({ seq: 3, runId: 'run', event: null })
})

const good: object[] = [
  { type: 'run.start', agent: 'claude' },
  { type: 'run.session', sessionId: 'x' },
  { type: 'step.open', stepId: 's', body: { kind: 'shell', command: 'ls', output: '', later: true } },
  { type: 'step.open', stepId: 't', body: { kind: 'todo', items: [{ text: 'a', state: 'done' }] } },
  { type: 'step.open', stepId: 'u', body: { kind: 'steer', text: 'also this' } },
  { type: 'step.update', stepId: 's', body: { kind: 'shell', exitCode: 0 } },
  { type: 'step.update', stepId: 's', body: { kind: 'tool' } },
  { type: 'step.stream', stepId: 's', field: 'output', chunk: 'a' },
  { type: 'step.close', stepId: 's', state: 'ok' },
  { type: 'request.open', request: { id: 'r', kind: 'permission', action: 'shell', summary: 'ls' } },
  { type: 'request.close', requestId: 'r' },
  { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, costUsd: null } },
  { type: 'limits', limits: { windows: [{ id: 'weekly', label: 'Weekly', usedPercent: 3 }], at } },
  { type: 'models', models: [] },
  { type: 'commands', commands: [] },
  { type: 'notice', level: 'info', text: 'hi' },
  { type: 'run.end', result: 'done' },
]
test.each(good)('$type is kept whole', (event) => {
  expect(readAgentEvent(numbered(1, event))?.event).toEqual({ runId: 'run', at, ...event } as AgentEvent)
})

const onEnd = vi.fn(async () => {})
beforeEach(() => onEnd.mockClear())
const resume = () =>
  resumeAgentRun({ userId: 'u', taskId: 't', chatId: 'chat', messageId: 'run', sandboxId: 'sandbox', startedAt: Date.now(), onEnd })

test('a run carries on past what’s malformed, to its end', async () => {
  await resume()
  const send = (data: unknown) => mocks.onEvent!('agent.event', data)
  for (const data of [null, 'text', { seq: 1 }, { seq: 1, event: null }]) send(data)
  send(numbered(1, { type: 'step.open', stepId: 's', body: { kind: 'reply', text: 'Hel' } }))
  send(numbered(2, { type: 'step.update', stepId: 's', body: { kind: 'reply', text: 7 } }))
  send(numbered(3, { type: 'from-the-future' }))
  send(numbered(4, { type: 'step.stream', stepId: 's', field: 'text', chunk: 'lo' }))
  expect(liveRunForChat('chat')?.state.steps).toEqual([expect.objectContaining({ text: 'Hello' })])
  send(numbered(5, { type: 'run.end', result: 'done' }))
  await vi.waitFor(() => expect(liveRunForChat('chat')).toBeUndefined())
  expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ status: 'DONE', content: 'Hello' }))
})

test('so does one caught up with', async () => {
  mocks.replay.mockResolvedValueOnce({
    events: [null, numbered(1, { type: 'usage' }), numbered(2, { type: 'run.end', result: 'stopped' })],
  })
  await resume()
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledOnce())
})
