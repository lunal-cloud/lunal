import type { AgentEventEnvelope } from '@lunal/shared'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DRIVERS, registerAgents } from '../src/agents/index.ts'
import type { Driver, DriverFactory, Emit, RunOutcome, RunRequest } from '../src/agents/driver.ts'
import type { Rpc } from '../src/rpc.ts'

/*
 * What the daemon makes of an agent's turns: one run, from the message that
 * started it to its end, whatever the user sends meanwhile. The agent here
 * is a stand-in that does as each test says.
 */

vi.mock('../src/login-path.ts', () => ({ withLoginPath: async () => {} }))
// Needs Bun, as it's imported.
vi.mock('../src/agents/tool-bridge.ts', () => ({ ToolBridge: class {} }))

/** The stand-in: every turn it's given, for the test to end. */
class Agent implements Driver {
  turns: { request: RunRequest; end: (outcome: RunOutcome) => void }[] = []
  steers: unknown[] = []
  closed = false
  /** How each start ahead of a message goes: set by a test that has any. */
  warm?: (request: { emit: Emit }) => Promise<void>
  constructor(readonly sessionId?: string) {}
  async run(request: RunRequest) {
    return new Promise<RunOutcome>((end) => this.turns.push({ request, end }))
  }
  async steer(parts: unknown) {
    this.steers.push(parts)
    return true
  }
  stop() {
    this.turns.at(-1)?.end({ result: 'stopped' })
  }
  reply() {}
  close() {
    this.closed = true
  }
}

/** The run's messages from the user, by whether the agent has them. */
const steersShown = () =>
  events.flatMap(({ event }) =>
    event.type === 'step.close' && event.stepId.startsWith('steer-') ? [`${event.stepId.slice(6)} ${event.state}`] : [],
  )

let agents: Agent[] = []
let warm: Agent['warm']
let events: AgentEventEnvelope[] = []
let call: (method: string, params: unknown) => Promise<any>
const real = DRIVERS.codex
let chats = 0
let chatId = ''

beforeEach(() => {
  agents = []
  events = []
  warm = undefined
  chatId = `chat-${++chats}`
  DRIVERS.codex = ((setup) => {
    const agent = new Agent(setup.sessionId)
    agent.warm = warm
    agents.push(agent)
    return agent
  }) as DriverFactory
  const methods = new Map<string, (params: unknown) => Promise<unknown>>()
  registerAgents({
    on: (name: string, handler: (params: unknown) => Promise<unknown>) => methods.set(name, handler),
    onNotify: (name: string, handler: (params: unknown) => void) => methods.set(name, async (params) => handler(params)),
    emit: (name: string, data: unknown) => void (name === 'agent.event' && events.push(data as AgentEventEnvelope)),
  } as unknown as Rpc)
  call = (method, params) => methods.get(method)!(params)
})
afterEach(() => void (DRIVERS.codex = real))

const text = (value: string) => [{ kind: 'text' as const, text: value }]
const start = (runId: string, prompt = 'go', sessionId?: string) =>
  call('agent.start', { chatId, runId, agent: 'codex', cwd: '/tmp', env: {}, sessionId, prompt: { parts: text(prompt), access: 'full' } })
const warmUp = (sessionId?: string) =>
  call('agent.warm', { chatId, agent: 'codex', cwd: '/tmp', env: {}, sessionId, prompt: { access: 'full' } })
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const types = () => events.map(({ event }) => event.type)
const limits = { windows: [{ id: 'weekly', label: 'Weekly', usedPercent: 4 }], at: 1 }

test('what’s read about the account after a run comes after its end, and nothing else does', async () => {
  await start('late-1')
  const { request, end } = agents[0]!.turns[0]!
  const emit: Emit = request.emit
  end({ result: 'done' })
  await settle()
  expect(types()).toEqual(['run.start', 'run.end'])
  emit({ type: 'limits', limits })
  emit({ type: 'notice', level: 'info', text: 'too late' })
  expect(types()).toEqual(['run.start', 'run.end', 'limits'])
  expect(events.map(({ seq }) => seq)).toEqual([1, 2, 3])
  // The chat is free as soon as the run ends.
  await start('late-2')
  expect(agents).toHaveLength(1)
  expect(agents[0]!.turns).toHaveLength(2)
})

describe('an agent started while its message is typed', () => {
  test('is the one that gets the message, once it’s up, with what it said meanwhile', async () => {
    let up = () => {}
    warm = async ({ emit }) => {
      emit({ type: 'run.session', sessionId: 'fresh' })
      await new Promise<void>((resolve) => (up = resolve))
    }
    // The message right behind it: one agent, not two.
    const [warmed] = await Promise.all([warmUp(), start('warm-1', 'hello')])
    expect(warmed).toEqual({ warming: true })
    expect(agents).toHaveLength(1)
    await settle()
    expect(agents[0]!.turns).toHaveLength(0)
    up()
    await settle()
    expect(agents[0]!.turns[0]!.request.parts).toEqual(text('hello'))
    expect(types()).toEqual(['run.start', 'run.session'])
    // At work: nothing to start.
    expect(await warmUp()).toEqual({ warming: false })
  })

  test('that can’t start gives way to a fresh one, on the chat’s latest session', async () => {
    let fail = () => {}
    warm = () => new Promise<void>((_resolve, reject) => (fail = () => reject(new Error('no'))))
    await warmUp('old')
    await start('warm-2', 'hello', 'new')
    fail()
    await settle()
    expect(agents.map(({ sessionId, closed, turns }) => [sessionId, closed, turns.length])).toEqual([
      ['old', true, 0],
      ['new', false, 1],
    ])
  })

  test('is let go when it can’t start and no message came, and when its chat is closed on the way', async () => {
    warm = async () => {
      throw new Error('no')
    }
    await warmUp()
    await settle()
    expect(agents[0]!.closed).toBe(true)

    let up = () => {}
    warm = () => new Promise<void>((resolve) => (up = resolve))
    await warmUp()
    await call('agent.close', { chatId })
    agents[1]!.closed = false
    up()
    await settle()
    expect(agents[1]!.closed).toBe(true)
  })

  test('takes no turn when the user stopped the message before it was up', async () => {
    let up = () => {}
    warm = () => new Promise<void>((resolve) => (up = resolve))
    await warmUp()
    await start('warm-3')
    await call('agent.input', { chatId, input: { type: 'stop', runId: 'warm-3' } }).catch(() => {})
    up()
    await settle()
    expect(agents[0]!.turns).toHaveLength(0)
    expect(events.at(-1)!.event).toMatchObject({ type: 'run.end', result: 'stopped' })
  })
})

describe('a message sent now', () => {
  const steer = (runId: string, steerId: string, now?: boolean) =>
    call('agent.steer', { chatId, input: { type: 'steer', runId, steerId, parts: text(steerId), shown: { text: steerId }, now } })
  const tool = (emit: Emit, stepId: string) => emit({ type: 'step.open', stepId, body: { kind: 'shell', command: 'ls', output: '' } })

  test('stops the turn and starts the next in the same run, with what the agent hadn’t read before it', async () => {
    await start('now-1')
    await settle()
    const [agent] = agents
    const { emit } = agent!.turns[0]!.request
    tool(emit, 'one')
    await steer('now-1', 'read')
    await settle()
    emit({ type: 'step.close', stepId: 'one', state: 'ok' })
    // On to something else after its tool came back: it has read the first. Not the second.
    tool(emit, 'two')
    await steer('now-1', 'unread')
    await settle()
    await steer('now-1', 'stop that', true)
    await settle()
    expect(agent!.turns).toHaveLength(2)
    expect(agent!.turns[1]!.request.parts).toEqual([...text('unread'), ...text('stop that')])
    // What was cut off shows so, and each message is taken in once.
    expect(events.map(({ event }) => event)).toContainEqual(expect.objectContaining({ type: 'step.close', stepId: 'two', state: 'failed' }))
    expect(steersShown()).toEqual(['read ok', 'unread ok', 'stop that ok'])
    agent!.turns[1]!.end({ result: 'done' })
    await settle()
    expect(types().filter((type) => type === 'run.end')).toHaveLength(1)
    expect(events.at(-1)!.event).toMatchObject({ type: 'run.end', result: 'done' })
  })

  test('is left to an agent that can be cut short without ending its turn', async () => {
    await start('now-2')
    await settle()
    const cuts: unknown[] = []
    Object.assign(agents[0]!, { interject: async (parts: unknown) => !!cuts.push(parts) })
    await steer('now-2', 'this', true)
    await settle()
    expect(cuts).toEqual([text('this')])
    expect(agents[0]!.turns).toHaveLength(1)
    expect(steersShown()).toEqual(['this ok'])
  })

  test('while the agent is still starting goes with the first message', async () => {
    let up = () => {}
    warm = () => new Promise<void>((resolve) => (up = resolve))
    await warmUp()
    await start('now-3', 'first')
    await steer('now-3', 'and this', true)
    up()
    await settle()
    expect(agents[0]!.turns.map(({ request }) => request.parts)).toEqual([[...text('first'), ...text('and this')]])
  })
})
