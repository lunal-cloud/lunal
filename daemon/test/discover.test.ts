import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { StreamEvent } from '../src/agents/driver.ts'

/*
 * Discovery starts the agent with no prompt and reads the models (and commands)
 * it offers, so a key can show them before its first task. The agents here are
 * stand-ins that answer the way the real ones do.
 */

const bun = globalThis as { Bun?: { sleep: (ms: number) => Promise<void> } }
bun.Bun = { sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) }

type Pending = { method: string; params: unknown; resolve: (value: unknown) => void }
type Handlers = {
  onNotification: (method: string, params: unknown) => void
  onRequest: (method: string, params: unknown) => Promise<unknown>
}

/** The ACP agent a discovery is talking to. */
const acp = {
  requests: [] as Pending[],
  handlers: null as Handlers | null,
  killed: false,
}

vi.mock('../src/agents/lunal-tools.ts', () => ({
  describeLunalTool: () => undefined,
  goesAhead: () => false,
  lunalStep: () => null,
  lunalToolName: () => null,
  lunalTools: () => [],
  SERVER: 'lunal',
}))
vi.mock('../src/agents/tool-bridge.ts', () => ({
  ToolBridge: class {
    command() {
      return Promise.resolve(null)
    }
    close() {}
  },
}))
vi.mock('../src/agents/line-rpc.ts', () => ({
  RpcError: class RpcError extends Error {
    constructor(
      readonly code: number,
      message: string,
    ) {
      super(message)
    }
  },
  spawnAgent: () => ({
    kill() {
      acp.killed = true
    },
  }),
  LineRpc: class {
    constructor(_proc: unknown, options: Handlers) {
      acp.handlers = options
    }
    request(method: string, params: unknown) {
      return new Promise((resolve) => acp.requests.push({ method, params, resolve }))
    }
    notify() {}
    kill() {
      acp.killed = true
    }
  },
}))
vi.mock('../src/windows.ts', () => ({ findCommand: () => '/usr/bin/agent' }))

const copilotModels = vi.fn(async () => [
  { id: 'gpt-5', name: 'GPT-5', supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low' },
])
const copilotCommands = vi.fn(async () => ({ commands: [{ name: 'explain', description: 'Explain the code' }] }))
vi.mock('@microsoft/copilot-sdk', () => ({
  RuntimeConnection: { forSpawnedStdio: () => ({}) },
  CopilotClient: class {
    listModels = copilotModels
    rpc = { account: { getQuota: async () => null } }
    async start() {}
    async stop() {}
    async createSession() {
      return {
        sessionId: 'copilot-1',
        rpc: { commands: { list: copilotCommands } },
        on: () => () => {},
        disconnect: async () => {},
      }
    }
  },
}))

const cursorList = vi.fn(async () => [{ id: 'composer-2', displayName: 'Composer 2', description: 'Fast' }])
const cursorCreate = vi.fn()
vi.mock('../src/agents/sdk.ts', () => ({
  loadSdk: async () => ({ Cursor: { models: { list: cursorList } }, Agent: { create: cursorCreate } }),
}))

const museModels = vi.fn(async () => ({
  models: [
    {
      modelId: 'muse-1',
      displayLabel: 'Muse 1',
      description: 'Meta',
      reasoningEffortVariants: [{ tier: 'low' }],
      defaultReasoningEffort: 'low',
    },
  ],
}))
const museStart = vi.fn(async () => ({ sessionId: 'muse-1', onApproval() {} }))
vi.mock('@muse-code/sdk', () => ({
  MuseCapabilityNotGrantedError: class MuseCapabilityNotGrantedError extends Error {},
  MuseClient: {
    spawn: async () => ({
      onNotification() {},
      listModels: museModels,
      resumeSession: async () => null,
      startSession: museStart,
      close: async () => {},
    }),
  },
}))

const eventsOf = () => {
  const events: StreamEvent[] = []
  return { events, emit: (event: StreamEvent) => events.push(event) }
}

beforeEach(() => {
  acp.requests = []
  acp.handlers = null
  acp.killed = false
  vi.clearAllMocks()
})

describe('ACP discovery', () => {
  test('opens a session, reads its models and commands, and closes', async () => {
    const { acpDriver } = await import('../src/agents/acp.ts')
    const driver = acpDriver(['gemini', '--acp'])({ cwd: '/tmp', env: {} })
    expect(driver.discover).toBeTypeOf('function')
    const { events, emit } = eventsOf()
    const done = driver.discover!(emit)

    await vi.waitFor(() => expect(acp.requests.map((call) => call.method)).toContain('initialize'))
    acp.requests.find((call) => call.method === 'initialize')!.resolve({ protocolVersion: 1, agentCapabilities: {} })
    await vi.waitFor(() => expect(acp.requests.map((call) => call.method)).toContain('session/new'))
    const session = acp.requests.find((call) => call.method === 'session/new')!
    expect(session.params).toMatchObject({ cwd: '/tmp' })
    // Commands are a session update, sent as the session opens; no prompt is sent.
    acp.handlers!.onNotification('session/update', {
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: '/init', description: 'Start', input: { hint: 'path' } }],
      },
    })
    session.resolve({
      sessionId: 's1',
      models: { availableModels: [{ modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: 'Pro' }] },
    })

    await done
    expect(events).toContainEqual({
      type: 'models',
      models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Pro' }],
    })
    expect(events).toContainEqual({ type: 'commands', commands: [{ name: 'init', description: 'Start', hint: 'path' }] })
    expect(acp.requests.map((call) => call.method)).not.toContain('session/prompt')
    driver.close()
    expect(acp.killed).toBe(true)
  })
})

describe('agents that list from their own client', () => {
  test('Copilot starts a session and reports its plan’s models and commands', async () => {
    const { copilotDriver } = await import('../src/agents/copilot.ts')
    const driver = copilotDriver({ cwd: '/tmp', env: { COPILOT_GITHUB_TOKEN: 'gho_x' } })
    expect(driver.discover).toBeTypeOf('function')
    const { events, emit } = eventsOf()
    await driver.discover!(emit)
    expect(events).toContainEqual({
      type: 'models',
      models: [{ id: 'gpt-5', label: 'GPT-5', efforts: ['low', 'high'], defaultEffort: 'low' }],
    })
    expect(events).toContainEqual({ type: 'commands', commands: [{ name: 'explain', description: 'Explain the code' }] })
    expect(copilotModels).toHaveBeenCalledTimes(1)
    expect(copilotCommands).toHaveBeenCalledTimes(1)
  })

  test('Cursor reads the account’s models without starting a turn', async () => {
    const { cursorDriver } = await import('../src/agents/cursor.ts')
    const driver = cursorDriver({ cwd: '/tmp', env: { CURSOR_API_KEY: 'key' } })
    expect(driver.discover).toBeTypeOf('function')
    const { events, emit } = eventsOf()
    await driver.discover!(emit)
    expect(cursorList).toHaveBeenCalledWith({ apiKey: 'key' })
    expect(cursorCreate).not.toHaveBeenCalled()
    expect(events).toContainEqual({ type: 'models', models: [{ id: 'composer-2', label: 'Composer 2', description: 'Fast' }] })
  })

  test('Muse opens a session and reports the account’s models', async () => {
    const { museDriver } = await import('../src/agents/muse.ts')
    const driver = museDriver({ cwd: '/tmp', env: { META_API_KEY: 'key' } })
    expect(driver.discover).toBeTypeOf('function')
    const { events, emit } = eventsOf()
    await driver.discover!(emit)
    expect(museStart).toHaveBeenCalled()
    expect(museModels).toHaveBeenCalledTimes(1)
    expect(events).toContainEqual({
      type: 'models',
      models: [{ id: 'muse-1', label: 'Muse 1', description: 'Meta', efforts: ['low'], defaultEffort: 'low' }],
    })
  })
})
