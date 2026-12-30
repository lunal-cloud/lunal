import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Driver, RunOutcome, StreamEvent } from '../src/agents/driver.ts'
import { queryDriver, type QueryAgent } from '../src/agents/sdk-query.ts'

/*
 * Claude's turns as its CLI reports them: a message sent now cuts short what
 * it's doing, and it goes on with that in the same run. The CLI here answers
 * as the real one was seen to.
 */

// These need Bun.
vi.mock('../src/windows.ts', () => ({ findCommand: () => 'claude' }))
vi.mock('../src/agents/tool-bridge.ts', () => ({ ToolBridge: class {} }))

type Sent = { uuid?: string; message: { content: unknown } }

/** The CLI: what it was sent, and what it says next. */
class Cli {
  sent: Sent[] = []
  log: string[] = []
  closed = false
  private out: unknown[] = []
  private wake = () => {}
  constructor(inbox: AsyncIterable<unknown>) {
    void (async () => {
      for await (const message of inbox) {
        this.sent.push(message as Sent)
        this.log.push('message')
      }
    })()
  }
  says(message: unknown) {
    this.out.push(message)
    this.wake()
  }
  result(subtype: string, taken: (string | undefined)[]) {
    this.says({ type: 'result', subtype, is_error: subtype !== 'success', user_message_uuids: taken, usage: {} })
  }
  async interrupt() {
    this.log.push('interrupt')
  }
  async setPermissionMode() {}
  async setModel() {}
  close() {
    this.closed = true
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.out.length) yield this.out.shift()
      await new Promise<void>((resolve) => (this.wake = resolve))
    }
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const text = (value: string) => [{ kind: 'text' as const, text: value }]
let clis: Cli[] = []
let driver: Driver
let outcome: RunOutcome | null = null
let events: StreamEvent[] = []

beforeEach(async () => {
  clis = []
  outcome = null
  events = []
  const agent = {
    name: 'Claude Code',
    command: 'claude',
    modes: { full: 'full', confirm: 'confirm', plan: 'plan' },
    questionTool: null,
    steers: true,
    shellTools: new Set(),
    editTools: new Set(),
    stepOf: () => ({ kind: 'tool', name: 'x', output: '' }),
    open: ({ prompt }: { prompt: AsyncIterable<unknown> }) => {
      const cli = new Cli(prompt)
      clis.push(cli)
      return cli
    },
  } as unknown as QueryAgent
  driver = queryDriver(agent)({ cwd: '/tmp', env: {} })
  void driver.run({ runId: 'r', parts: text('go'), access: 'full', emit: (event) => events.push(event) }).then((value) => (outcome = value))
  await settle()
})

describe('a message sent now', () => {
  test('cuts the turn short first, and the run goes on until it’s answered', async () => {
    await driver.steer!(text('earlier'))
    expect(await driver.interject!(text('now'))).toBe(true)
    await settle()
    const [cli] = clis
    expect(cli!.sent).toHaveLength(3)
    expect(cli!.log.at(-1)).toBe('message')
    expect(cli!.log.filter((what) => what === 'interrupt')).toHaveLength(1)
    const [, earlier, now] = cli!.sent
    cli!.result('error_during_execution', [])
    await settle()
    expect(outcome).toBeNull()
    // The one waiting from before is answered, then this.
    cli!.result('success', [earlier!.uuid])
    await settle()
    expect(outcome).toBeNull()
    cli!.result('success', [now!.uuid])
    await settle()
    expect(outcome).toEqual({ result: 'done' })
    expect(cli!.closed).toBe(false)
  })

  test('goes again when the cut caught it too', async () => {
    await driver.interject!(text('now'))
    await settle()
    const [cli] = clis
    cli!.result('error_during_execution', [cli!.sent[1]!.uuid])
    await settle()
    expect(outcome).toBeNull()
    expect(cli!.sent).toHaveLength(3)
    expect(cli!.sent[2]!.message).toEqual(cli!.sent[1]!.message)
    // Only once: failing now is failing.
    cli!.result('error_during_execution', [cli!.sent[2]!.uuid])
    await settle()
    expect(outcome).toMatchObject({ result: 'failed' })
  })

  test('shows what it cut off as stopped, not as refused by the user', async () => {
    const [cli] = clis
    cli!.says({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'tool', name: 'x', input: {} }] } })
    await settle()
    await driver.interject!(text('now'))
    const content = [
      {
        type: 'tool_result',
        tool_use_id: 'tool',
        is_error: true,
        content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      },
    ]
    cli!.says({ type: 'user', message: { content } })
    await settle()
    expect(events.filter(({ type }) => type.startsWith('step')).slice(1)).toEqual([
      { type: 'step.close', stepId: 'tool', state: 'failed', error: undefined },
    ])
  })

  test('is over when the user stops it', async () => {
    await driver.interject!(text('now'))
    driver.stop()
    clis[0]!.result('error_during_execution', [])
    await settle()
    expect(outcome).toEqual({ result: 'stopped' })
    expect(await driver.interject!(text('again'))).toBe(false)
  })
})
