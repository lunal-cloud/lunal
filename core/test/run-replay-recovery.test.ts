import { emptyRun, foldRun, type RunState } from '@lunal/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HttpError } from '../src/lib/http-error.js'

const replay = vi.fn()
const unfollow = vi.fn()
const follow = vi.fn((_id: string, _listeners: { onEvent: (name: string, data: unknown) => void }) => unfollow)
const save = vi.fn()
const onEnd = vi.fn()
const sandbox = vi.fn()
vi.mock('../src/lib/prisma.js', () => ({
  prisma: { taskMessage: { update: save, findUnique: async () => ({ status: 'RUNNING' }) } },
}))
vi.mock('../src/services/daemon-service.js', () => ({ callSandbox: sandbox, ensureDaemon: vi.fn() }))
vi.mock('../src/services/daemon-gateway.js', () => ({
  callDaemon: replay,
  followDaemon: follow,
  notifyDaemon: vi.fn(),
  waitForDaemon: async () => true,
}))
vi.mock('../src/services/sandbox-service.js', () => ({ holdSandbox: async () => ({ touch: vi.fn() }) }))
vi.mock('../src/services/sandbox-vars.js', () => ({ liveSharedVars: async () => ({}) }))
vi.mock('../src/services/sandbox-setup.js', () => ({ markSetup: async () => {}, setupKey: (value: string) => value, setupOf: () => ({}) }))
vi.mock('../src/services/credential-service.js', async () => {
  const { codex } = await import('../src/agents/more.js')
  return {
    getCredential: async () => ({ provider: 'codex' }),
    requireAgent: () => codex,
    revealCredentials: () => ({}),
    agentSetup: () => ({}),
  }
})
const { resumeAgentRun, liveRunForChat, startAgentRun, stopAgentRun, steerChat, dropHeldSteers, watchChat } =
  await import('../src/services/agent-run-service.js')
const input = { userId: 'u', taskId: 't', chatId: 'c', messageId: 'm', sandboxId: 's', startedAt: 1, onEnd }
const saved: RunState = {
  ...foldRun(emptyRun('m', 1), { type: 'step.open', runId: 'm', at: 2, stepId: 'a', body: { kind: 'reply', text: 'saved' } }),
  seq: 20001,
}
const end = { type: 'run.end', runId: 'm', at: 4, result: 'done' }

beforeEach(() => {
  vi.clearAllMocks()
  save.mockResolvedValue({})
  onEnd.mockResolvedValue(undefined)
  replay.mockResolvedValue({ events: [], ended: false })
  sandbox.mockResolvedValue({ exitCode: 0, stdout: '', taken: true })
})
afterEach(async () => {
  await stopAgentRun('c')
  dropHeldSteers('m')
  vi.useRealTimers()
})

const expectListenerReleased = () => {
  expect(follow).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(14_999)
  expect(unfollow).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(unfollow).toHaveBeenCalledOnce()
}

it.each(['missing daemon', 'wrapped buffer', 'missing final event'])('ends a lost run and preserves its steps: %s', async (reason) => {
  vi.useFakeTimers()
  if (reason === 'missing daemon') replay.mockRejectedValueOnce(new HttpError(404, 'daemon_not_found', 'Gone'))
  else replay.mockResolvedValueOnce({ events: reason === 'wrapped buffer' ? [{ seq: 20005, event: end }] : [], ended: true })
  await resumeAgentRun({ ...input, state: saved })
  expect(liveRunForChat('c')).toBeUndefined()
  expectListenerReleased()
  expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ status: 'FAILED' }))
  expect(save.mock.calls.at(-1)?.[0].data.run).toMatchObject({ status: 'failed', steps: [{ text: 'saved' }] })
})

it('resumes after the saved cursor, ignoring overlaps and applying the tail once', async () => {
  const chunk = { type: 'step.stream', runId: 'm', at: 3, stepId: 'a', field: 'text', chunk: ' tail' }
  replay.mockResolvedValueOnce({
    events: [
      { seq: 20001, event: chunk },
      { seq: 20002, event: chunk },
      { seq: 20003, event: end },
    ],
    ended: true,
  })
  await resumeAgentRun({ ...input, state: saved })
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledOnce())
  expect(replay).toHaveBeenCalledWith('s', 'agent.replay', { runId: 'm', after: 20001 })
  expect(save.mock.calls.at(-1)?.[0].data.run).toMatchObject({ seq: 20003, status: 'done', steps: [{ text: 'saved tail' }] })
})

it('isolates a throwing subscriber and still finalizes the run', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const broken = vi.fn(() => {
    throw new Error('subscriber failed')
  })
  const healthy = vi.fn()
  const clearHeartbeat = vi.spyOn(globalThis, 'clearInterval')
  const unwatchBroken = watchChat('c', broken)
  const unwatchHealthy = watchChat('c', healthy)
  try {
    replay.mockResolvedValueOnce({ events: [{ seq: 20002, event: end }], ended: true })
    await resumeAgentRun({ ...input, state: saved })

    const events = ['started', 'run.end', 'closed']
    expect(broken.mock.calls).toHaveLength(events.length)
    expect(healthy.mock.calls.map(([event]) => event.type)).toEqual(events)
    expect(warn).toHaveBeenCalledTimes(events.length)
    expectListenerReleased()
    expect(clearHeartbeat).toHaveBeenCalled()
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'DONE', content: 'saved' }))
    expect(liveRunForChat('c')).toBeUndefined()
  } finally {
    unwatchBroken()
    unwatchHealthy()
    clearHeartbeat.mockRestore()
    warn.mockRestore()
  }
})

it('requests a second replay when a new gap arrives after the daemon took its snapshot', async () => {
  const snapshot = Promise.withResolvers<{ events: []; ended: boolean }>()
  const chunk = { type: 'step.stream', runId: 'm', at: 3, stepId: 'a', field: 'text', chunk: ' tail' }
  replay.mockReturnValueOnce(snapshot.promise).mockResolvedValueOnce({
    events: [
      { seq: 20002, event: chunk },
      { seq: 20003, event: end },
    ],
    ended: true,
  })
  const resuming = resumeAgentRun({ ...input, state: saved })
  await vi.waitFor(() => expect(replay).toHaveBeenCalledOnce())
  follow.mock.calls[0]![1].onEvent('agent.event', { seq: 20003, event: end })
  snapshot.resolve({ events: [], ended: false })
  await resuming
  expect(replay).toHaveBeenCalledTimes(2)
  expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ status: 'DONE', content: 'saved tail' }))
})

it('registers recovery before the first await so a concurrent stop can find it', async () => {
  const resuming = resumeAgentRun({ ...input, state: saved })
  const stopping = stopAgentRun('c', 'm')
  await resuming
  expect(await stopping).toBe(true)
  expect(replay).not.toHaveBeenCalled()
  expect(onEnd).toHaveBeenCalledOnce()
})

it('releases the run even if the completion callback fails', async () => {
  vi.useFakeTimers()
  onEnd.mockRejectedValueOnce(new Error('completion failed'))
  await expect(resumeAgentRun({ ...input, state: { ...saved, status: 'done' } })).rejects.toThrow('completion failed')
  expectListenerReleased()
  expect(liveRunForChat('c')).toBeUndefined()
})

it('replays a complete run without a saved cursor', async () => {
  replay.mockResolvedValueOnce({ events: [{ seq: 1, event: end }], ended: true })
  await resumeAgentRun({ ...input, state: emptyRun('m', 1) })
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ status: 'DONE' })))
  expect(replay).toHaveBeenCalledWith('s', 'agent.replay', { runId: 'm', after: 0 })
})

const start = (message: Promise<{ prompt: string }>) =>
  startAgentRun({
    ...input,
    sandbox: { id: input.sandboxId } as Parameters<typeof startAgentRun>[0]['sandbox'],
    message,
    cwd: '/',
    agentCredentialId: 'agent',
    sessionId: null,
    model: null,
    effort: null,
    access: 'plan',
    setPhase: async () => {},
  })

it('does not start a stopped agent after an upload completes', async () => {
  const upload = Promise.withResolvers<{ prompt: string }>()
  const starting = start(upload.promise)
  await vi.waitFor(() => expect(liveRunForChat('c')).toBeDefined())
  expect(await stopAgentRun('c')).toBe(true)
  upload.resolve({ prompt: 'hello' })
  await starting
  expect(sandbox.mock.calls.map((call) => call[2])).not.toContain('agent.start')
  expect(onEnd).toHaveBeenCalledOnce()
})

it('keeps a new steer behind held ones and discards only undelivered files', async () => {
  const first = Promise.withResolvers<[]>()
  const discard = vi.fn()
  const queue = (id: string) =>
    steerChat('c', 'm', {
      steerId: id,
      shown: { text: id },
      onDiscard: async () => {
        discard(id)
      },
      parts: async () => (id === 'first' ? first.promise : []),
    })
  const sent: string[] = []
  sandbox.mockImplementation(async (_user, _box, method, args) => {
    if (method !== 'agent.steer') return { exitCode: 0, stdout: '' }
    sent.push(args.input.steerId)
    return { taken: args.input.steerId !== 'middle' }
  })
  await queue('first')
  await queue('middle')
  await start(Promise.resolve({ prompt: 'hello' }))
  expect(await queue('last')).toBe('held')
  expect(sent).toEqual([])
  first.resolve([])
  await vi.waitFor(() => expect(sent).toEqual(['first', 'middle', 'last']))
  expect(discard.mock.calls).toEqual([['middle']])
  expect(liveRunForChat('c')?.state.notices).toContainEqual(
    expect.objectContaining({ level: 'error', text: expect.stringContaining('middle') }),
  )
})
