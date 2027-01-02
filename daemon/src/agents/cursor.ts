import type { SDKAgent, SDKCustomTool, Run } from '@cursor/sdk'
import type { AccessMode, AgentModel, StepBody, StepKind, TodoItem } from '@lunal/shared'
import { afterwards, DISCOVER_WAIT_MS, promptText, reason, type Driver, type DriverFactory, type Emit, type RunOutcome } from './driver.ts'
import { lunalStep, lunalTools } from './lunal-tools.ts'
import { loadSdk } from './sdk.ts'

/*
 * Cursor through its SDK, which runs Cursor's agent itself (no CLI): a local
 * agent per chat working in the chat's folder, a send per run. Its deltas
 * stream the reply and thinking; its messages report tool calls and usage.
 * The SDK needs its own native helpers (sandbox, ripgrep) beside it on disk,
 * so it isn't built into the daemon: it's installed in the sandbox with npm
 * and loaded from there. It has no permission prompts. The user's terminals and
 * the desktop go in as its custom tools, which run here.
 */

type Json = Record<string, unknown>
type CursorSdk = typeof import('@cursor/sdk')
const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** Local agents need a model named; this when the chat leaves it to the default. */
const DEFAULT_MODEL = 'composer-2'

/** The SDK, from the sandbox's global npm packages, or its newest update. */
const load = (env: Record<string, string | undefined>) =>
  loadSdk<CursorSdk>(env, '@cursor/sdk/dist/esm/index.js', 'Cursor’s SDK isn’t installed in the sandbox.')

const todos = (raw: unknown): TodoItem[] =>
  (Array.isArray(raw) ? (raw as Json[]) : []).map((todo) => ({
    text: str(todo.content) || str(todo.title),
    state: /complete|done/i.test(str(todo.status)) ? 'done' : /progress/i.test(str(todo.status)) ? 'active' : 'pending',
  }))

/** A tool call as a step, from the tool's name and arguments. */
const stepOf = (name: string, input: Json): StepBody => {
  const path = str(input.path) || str(input.filePath) || str(input.file_path) || str(input.targetFile)
  switch (name.toLowerCase()) {
    case 'shell':
      return { kind: 'shell', command: str(input.command), output: '' }
    case 'read':
      return { kind: 'read', paths: [path] }
    case 'write':
      return { kind: 'edit', changes: [{ path, op: 'create' }] }
    case 'edit':
    case 'strreplace':
      return { kind: 'edit', changes: [{ path, op: 'modify' }] }
    case 'delete':
      return { kind: 'edit', changes: [{ path, op: 'delete' }] }
    case 'grep':
    case 'semsearch':
      return { kind: 'find', scope: 'code', query: str(input.pattern) || str(input.query) }
    case 'glob':
    case 'ls':
      return { kind: 'find', scope: 'files', query: str(input.pattern) || str(input.globPattern) || path }
    case 'updatetodos':
      return { kind: 'todo', items: todos(input.todos) }
    case 'task':
      return { kind: 'delegate', task: str(input.description) || str(input.prompt), output: '' }
    default: {
      // A custom tool comes as an MCP call, which names it in its arguments.
      const called = str(input.toolName) || str(input.name) || name
      return lunalStep(called, input.args ?? input.arguments ?? {}) ?? { kind: 'tool', name, input, output: '' }
    }
  }
}

const resultText = (result: unknown): string => {
  if (typeof result === 'string') return result
  if (!result || typeof result !== 'object') return ''
  const value = result as Json
  return str(value.output) || str(value.stdout) || str(value.content) || str(value.text) || ''
}

export const cursorDriver: DriverFactory = (setup) => {
  let agent: SDKAgent | null = null
  let run: Run | null = null
  let agentId = setup.sessionId ?? null
  let requestSeq = 0

  // The current run.
  let emit: Emit = () => {}
  let access: AccessMode = 'full'
  let stopping = false
  let steps = new Map<string, StepKind>()
  let closed = new Set<string>()
  let writing: { id: string; kind: 'reply' | 'thought' } | null = null
  let warned = false

  const customTools = Object.fromEntries(
    lunalTools(() => access).map(({ name, description, schema, looks, run }): [string, SDKCustomTool] => [
      name,
      {
        description,
        inputSchema: schema as SDKCustomTool['inputSchema'],
        annotations: { readOnlyHint: looks },
        execute: (args) => run(args),
      },
    ]),
  )

  const closeStep = (id: string, state: 'ok' | 'failed' | 'refused', error?: string) => {
    if (closed.has(id) || !steps.has(id)) return
    closed.add(id)
    emit({ type: 'step.close', stepId: id, state, error })
  }

  const write = (kind: 'reply' | 'thought', text: string) => {
    if (!text) return
    if (writing?.kind !== kind) {
      if (writing) closeStep(writing.id, 'ok')
      writing = { id: `${kind}-${++requestSeq}`, kind }
      steps.set(writing.id, kind)
      emit({ type: 'step.open', stepId: writing.id, body: { kind, text } })
    } else emit({ type: 'step.stream', stepId: writing.id, field: 'text', chunk: text })
  }

  const onUpdate = (update: Json) => {
    if (update.type === 'text-delta') write('reply', str(update.text))
    else if (update.type === 'thinking-delta') write('thought', str(update.text))
  }

  const onMessage = (message: Json) => {
    switch (message.type) {
      case 'tool_call': {
        const id = str(message.call_id)
        const name = str(message.name)
        const args = (message.args && typeof message.args === 'object' ? message.args : {}) as Json
        if (!steps.has(id)) {
          if (writing) closeStep(writing.id, 'ok')
          writing = null
          const body = stepOf(name, args)
          steps.set(id, body.kind)
          emit({ type: 'step.open', stepId: id, body })
        }
        const kind = steps.get(id)!
        if (message.status === 'running') return
        const output = resultText(message.result)
        if (output && (kind === 'shell' || kind === 'tool' || kind === 'delegate'))
          emit({ type: 'step.update', stepId: id, body: { kind, output } })
        closeStep(
          id,
          message.status === 'completed' ? 'ok' : 'failed',
          message.status === 'error' ? output.slice(0, 500) || undefined : undefined,
        )
        return
      }
      case 'usage': {
        const usage = (message.usage ?? {}) as Json
        emit({
          type: 'usage',
          usage: {
            inputTokens: (Number(usage.inputTokens) || 0) + (Number(usage.cacheReadTokens) || 0) + (Number(usage.cacheWriteTokens) || 0),
            outputTokens: Number(usage.outputTokens) || 0,
            cachedTokens: Number(usage.cacheReadTokens) || undefined,
          },
        })
        return
      }
    }
  }

  /** Once per conversation: the models this Cursor account can use. */
  let modelsRead = false
  const readModels = async (waitMs = 5_000) => {
    if (modelsRead) return
    modelsRead = true
    const { Cursor } = await load({ ...process.env, ...setup.env })
    const listed = await Promise.race([
      Cursor.models.list({ apiKey: setup.env.CURSOR_API_KEY }).catch(() => null),
      Bun.sleep(waitMs).then(() => null),
    ])
    const models: AgentModel[] = (listed ?? []).map((model) => ({
      id: model.id,
      label: model.displayName || model.id,
      description: model.description || undefined,
    }))
    if (models.length) emit({ type: 'models', models })
  }

  const open = async (model: string | undefined) => {
    const env = { ...process.env, ...setup.env }
    const { Agent } = await load(env)
    const options = {
      apiKey: setup.env.CURSOR_API_KEY,
      model: { id: model || DEFAULT_MODEL },
      local: { cwd: setup.cwd, customTools },
    }
    agent = agentId ? await Agent.resume(agentId, options).catch(() => Agent.create(options)) : await Agent.create(options)
    if (agent.agentId !== agentId) {
      agentId = agent.agentId
      emit({ type: 'run.session', sessionId: agentId })
    }
  }

  const driver: Driver = {
    async run(request) {
      emit = request.emit
      access = request.access
      stopping = false
      steps = new Map()
      closed = new Set()
      writing = null
      let outcome: RunOutcome
      try {
        if (!agent) await open(request.model)
        if (request.access === 'confirm' && !warned) {
          warned = true
          emit({ type: 'notice', level: 'info', text: 'Cursor can’t ask before it acts: it works on its own, inside its sandbox.' })
        }
        const mode: 'agent' | 'plan' = (request.access as AccessMode) === 'plan' ? 'plan' : 'agent'
        // Stopped before there was a turn to stop.
        if (stopping) throw new Error('Stopped.')
        run = await agent!.send(promptText(request.parts), {
          mode,
          model: { id: request.model || DEFAULT_MODEL },
          onDelta: ({ update }) => onUpdate(update as unknown as Json),
        })
        if (stopping) driver.stop()
        for await (const message of run.stream()) onMessage(message as unknown as Json)
        const result = await run.wait()
        outcome =
          stopping || result.status === 'cancelled'
            ? { result: 'stopped' }
            : result.status === 'finished'
              ? { result: 'done' }
              : { result: 'failed', error: str((result.error as unknown as Json | undefined)?.message) || `Cursor ${result.status}.` }
      } catch (error) {
        outcome = stopping ? { result: 'stopped' } : { result: 'failed', error: `Cursor: ${reason(error)}` }
      }
      run = null
      for (const id of steps.keys()) closeStep(id, outcome.result === 'done' ? 'ok' : 'failed')
      afterwards(readModels())
      return outcome
    },
    async warm(request) {
      emit = request.emit
      access = request.access
      if (!agent) await open(request.model)
    },
    async steer(parts) {
      const current = run
      if (!current?.steer || stopping) return false
      try {
        // Cursor says whether the turn took it in; anything else goes as the next turn.
        return (await current.steer(promptText(parts))) === 'complete_delivered'
      } catch {
        return false
      }
    },
    stop() {
      stopping = true
      void run?.cancel().catch(() => {})
    },
    reply() {
      // Cursor never asks.
      return false
    },
    close() {
      agent?.close()
      agent = null
    },
    async discover(report) {
      emit = report
      // The account's models come from its API: no agent is started, and no turn is sent.
      await readModels(DISCOVER_WAIT_MS)
    },
  }
  return driver
}
