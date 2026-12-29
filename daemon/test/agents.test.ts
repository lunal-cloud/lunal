import './bun-stub.ts'
import { expect, test } from 'vitest'
import type { Driver, RunOutcome } from '../src/agents/driver.ts'
import { acpDriver } from '../src/agents/acp.ts'
import { codexDriver } from '../src/agents/codex.ts'
import { queryDriver, type OpenQuery, type QueryAgent } from '../src/agents/sdk-query.ts'

type Json = Record<string, unknown>

/*
 * Driver tests with a fake child process: the drivers speak JSON-RPC over
 * stdio, so a fake that answers like the agent would is enough to drive a run.
 */

/** A stream the test pushes to: what a child process's stdout or stderr would be. */
class FakeStream implements AsyncIterable<Uint8Array> {
  private chunks: Uint8Array[] = []
  private waiting: ((result: IteratorResult<Uint8Array>) => void) | null = null
  private ended = false

  push(text: string) {
    const chunk = new TextEncoder().encode(text)
    if (this.waiting) {
      const resolve = this.waiting
      this.waiting = null
      resolve({ value: chunk, done: false })
    } else this.chunks.push(chunk)
  }

  end() {
    this.ended = true
    this.waiting?.({ value: undefined, done: true })
    this.waiting = null
  }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    return {
      next: () => {
        const chunk = this.chunks.shift()
        if (chunk) return Promise.resolve({ value: chunk, done: false })
        if (this.ended) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiting = resolve))
      },
    }
  }
}

/** A child process that answers JSON-RPC the way an ACP or Codex agent would. */
const fakeAgent = (answer: (message: Json, stdout: FakeStream) => Json | null) => {
  const stdout = new FakeStream()
  const stderr = new FakeStream()
  let exit: (code: number) => void = () => {}
  const exited = new Promise<number>((resolve) => (exit = resolve))
  const sent: Json[] = []
  const proc = {
    stdout,
    stderr,
    stdin: {
      write: (text: string) => {
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          const message = JSON.parse(line) as Json
          sent.push(message)
          const response = answer(message, stdout)
          if (response) stdout.push(`${JSON.stringify(response)}\n`)
        }
      },
      flush: () => {},
    },
    kill: () => exit(0),
    exited,
  }
  return { proc, sent, exit }
}

/** Every child process the driver starts, in order. */
let spawned: ReturnType<typeof fakeAgent>[] = []

const mockBun = (answer: (message: Json, stdout: FakeStream) => Json | null) => {
  spawned = []
  ;(globalThis as { Bun?: unknown }).Bun = {
    sleep: async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    which: () => 'node',
    spawn: () => {
      const agent = fakeAgent(answer)
      spawned.push(agent)
      return agent.proc
    },
  }
}

const waitFor = async (check: () => boolean, timeout = 5_000) => {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the fake agent')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const run = (driver: Driver, runId = 'run-1'): Promise<RunOutcome> =>
  driver.run({ runId, parts: [{ kind: 'text', text: 'hi' }], access: 'full', emit: () => {} })

/*
 * Claude Code (and every SDK agent): an effort change between runs ends the
 * old conversation, and must not fail the run that replaced it.
 */

/** An OpenQuery the test feeds messages to, and closes when the driver ends it. */
const makeQuery = () => {
  const queue: unknown[] = []
  let closed = false
  const waiters: ((result: IteratorResult<unknown>) => void)[] = []
  const query: OpenQuery = {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          const item = queue.shift()
          if (item !== undefined) return Promise.resolve({ value: item, done: false })
          if (closed) return Promise.resolve({ value: undefined, done: true })
          return new Promise((resolve) => waiters.push(resolve))
        },
      }
    },
    interrupt: async () => {},
    setPermissionMode: async () => {},
    setModel: async () => {},
    close: () => {
      closed = true
      for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true })
    },
  }
  return {
    query,
    push: (message: unknown) => {
      const waiter = waiters.shift()
      if (waiter) waiter({ value: message, done: false })
      else queue.push(message)
    },
  }
}

test('an effort change between runs ends the old conversation without failing the new run', async () => {
  const queries: ReturnType<typeof makeQuery>[] = []
  const agent: QueryAgent = {
    name: 'Fake',
    command: 'fake',
    modes: { full: 'full', confirm: 'confirm', plan: 'plan' },
    questionTool: null,
    steers: false,
    shellTools: new Set(),
    editTools: new Set(),
    stepOf: () => ({ kind: 'tool', name: 'fake', input: {}, output: '' }),
    open: () => {
      const made = makeQuery()
      queries.push(made)
      return made.query
    },
  }
  const driver = queryDriver(agent)({ cwd: '/tmp', env: {} })
  const emit = () => {}
  const first = driver.run({ runId: 'r1', parts: [{ kind: 'text', text: 'hi' }], effort: 'low', access: 'full', emit })
  queries[0]!.push({ type: 'result', subtype: 'success', is_error: false })
  await expect(first).resolves.toEqual({ result: 'done' })
  // The old conversation is still open: the next run changes the effort.
  const second = driver.run({ runId: 'r2', parts: [{ kind: 'text', text: 'again' }], effort: 'high', access: 'full', emit })
  queries[1]!.push({ type: 'result', subtype: 'success', is_error: false })
  await expect(second).resolves.toEqual({ result: 'done' })
})

/*
 * ACP (Gemini, Qwen, …): JSON-RPC over stdio.
 */

const acpAnswer = (message: Json): Json | null => {
  const { id, method } = message
  if (id === undefined || id === null) return null
  switch (method) {
    case 'initialize':
      return { id, result: { agentCapabilities: { loadSession: true }, promptCapabilities: { image: true } } }
    case 'session/new':
      return { id, result: { sessionId: 'session-1' } }
    case 'session/prompt':
      return { id, result: { stopReason: 'end_turn' } }
    default:
      return { id, result: {} }
  }
}

const acp = () => acpDriver(['gemini', '--acp'])({ cwd: '/tmp', env: {} })

test('ACP: a stop before the agent is ready ends the run', async () => {
  mockBun(() => null)
  const driver = acp()
  const started = run(driver)
  driver.stop()
  await expect(started).resolves.toEqual({ result: 'stopped' })
})

test('ACP: closing mid-run ends the run', async () => {
  mockBun((message) => (message.method === 'session/prompt' ? null : acpAnswer(message)))
  const driver = acp()
  const started = run(driver)
  await waitFor(() => spawned[0]!.sent.some((message) => message.method === 'session/prompt'))
  driver.close()
  await expect(started).resolves.toEqual({ result: 'stopped' })
})

test('ACP: a failed start is retried by the next run', async () => {
  let fail = true
  mockBun((message) => {
    if (message.method === 'initialize' && fail) return { id: message.id, error: { code: -32603, message: 'boom' } }
    return acpAnswer(message)
  })
  const driver = acp()
  await expect(run(driver)).resolves.toEqual({ result: 'failed', error: 'boom' })
  fail = false
  await expect(run(driver)).resolves.toEqual({ result: 'done' })
})

/*
 * Codex: JSON-RPC over stdio, a turn per run.
 */

const codexAnswer = (message: Json, stdout: FakeStream): Json | null => {
  const { id, method } = message
  if (id === undefined || id === null) return null
  switch (method) {
    case 'initialize':
      return { id, result: {} }
    case 'thread/start':
      return { id, result: { thread: { id: 'thread-1' } } }
    case 'thread/resume':
      return { id, result: {} }
    case 'turn/start':
      // Answer first, then say the turn completed.
      stdout.push(`${JSON.stringify({ id, result: { turn: { id: 'turn-1' } } })}\n`)
      stdout.push(`${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })}\n`)
      return null
    default:
      return { id, result: {} }
  }
}

const codex = () => codexDriver({ cwd: '/tmp', env: {} })

test('Codex: a stop before the server is ready ends the run', async () => {
  mockBun(() => null)
  const driver = codex()
  const started = run(driver)
  driver.stop()
  await expect(started).resolves.toEqual({ result: 'stopped' })
})

test('Codex: closing mid-run ends the run', async () => {
  mockBun((message, stdout) => (message.method === 'turn/start' ? null : codexAnswer(message, stdout)))
  const driver = codex()
  const started = run(driver)
  await waitFor(() => spawned[0]!.sent.some((message) => message.method === 'turn/start'))
  driver.close()
  await expect(started).resolves.toEqual({ result: 'stopped' })
})

test('Codex: a failed start is retried by the next run', async () => {
  let fail = true
  mockBun((message, stdout) => {
    if (message.method === 'initialize' && fail) return { id: message.id, error: { code: -32603, message: 'boom' } }
    return codexAnswer(message, stdout)
  })
  const driver = codex()
  await expect(run(driver)).resolves.toEqual({ result: 'failed', error: 'boom' })
  fail = false
  await expect(run(driver)).resolves.toEqual({ result: 'done' })
})

test('Codex: a run completes when its turn completes', async () => {
  mockBun(codexAnswer)
  const driver = codex()
  await expect(run(driver)).resolves.toEqual({ result: 'done' })
})
