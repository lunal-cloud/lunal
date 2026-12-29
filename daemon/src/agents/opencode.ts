import type { Subprocess } from 'bun'
import { createOpencodeClient, type OpencodeClient } from '@opencode-ai/sdk/v2/client'
import type { AccessMode, AgentCommand, AgentModel, PromptPart, RequestReply, StepBody, StepKind, TodoItem } from '@lunal/shared'
import {
  promptText,
  reason,
  Requests,
  StderrTail,
  type Driver,
  type DriverFactory,
  type Emit,
  type RunOutcome,
  type RunRequest,
} from './driver.ts'
import { describeLunalTool, goesAhead, LOOKING_TOOLS, lunalStep, lunalToolName, SERVER } from './lunal-tools.ts'
import { ToolBridge, type BridgeCommand } from './tool-bridge.ts'
import { commandLine } from '../windows.ts'

/*
 * OpenCode, through its SDK's client to its own server: `opencode serve` on
 * a random localhost port (started here, in the chat's folder and with its
 * keys, which the SDK's own launcher can't do), a session per chat, a prompt
 * per run, and the server's event stream for everything that happens. Parts
 * of the agent's messages become steps.
 */

type Json = Record<string, unknown>
const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** OpenCode's own agents: "plan" only reads, "build" does the work. */
const AGENT: Record<AccessMode, string> = { full: 'build', confirm: 'build', plan: 'plan' }

const EDIT_TOOLS = new Set(['edit', 'write', 'patch', 'apply_patch', 'multiedit'])

const todos = (raw: unknown): TodoItem[] =>
  (Array.isArray(raw) ? (raw as Json[]) : []).map((todo) => ({
    text: str(todo.content),
    state: todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'active' : 'pending',
  }))

/** A tool part as a step, from the tool's name and input. */
const stepOf = (tool: string, input: Json): StepBody => {
  const path = str(input.filePath) || str(input.path)
  switch (tool) {
    case 'bash':
      return { kind: 'shell', command: str(input.command), output: '' }
    case 'read':
      return { kind: 'read', paths: [path] }
    case 'write':
      return { kind: 'edit', changes: [{ path, op: 'create' }] }
    case 'grep':
      return { kind: 'find', scope: 'code', query: str(input.pattern) }
    case 'glob':
    case 'list':
      return { kind: 'find', scope: 'files', query: str(input.pattern) || path }
    case 'webfetch':
      return { kind: 'fetch', url: str(input.url) }
    case 'websearch':
      return { kind: 'find', scope: 'web', query: str(input.query) }
    case 'todowrite':
      return { kind: 'todo', items: todos(input.todos) }
    case 'task':
      return {
        kind: 'delegate',
        task: str(input.description) || str(input.prompt),
        helper: str(input.subagent_type) || undefined,
        output: '',
      }
    default:
      if (EDIT_TOOLS.has(tool)) return { kind: 'edit', changes: path ? [{ path, op: 'modify' }] : [] }
      return lunalStep(tool, input) ?? { kind: 'tool', name: tool, input, output: '' }
  }
}

/**
 * An OpenAI-compatible endpoint the user gave (its base URL in the env), as an
 * OpenCode provider named "custom", with the models it lists at /models, read
 * from here: it may be on the user's own network. Null without one.
 */
const customProvider = async (env: Record<string, string>): Promise<Json | null> => {
  const baseURL = env.LUNAL_CUSTOM_BASE_URL?.replace(/\/+$/, '')
  if (!baseURL) return null
  const ids = new Set<string>()
  try {
    const response = await fetch(`${baseURL}/models`, {
      headers: { authorization: `Bearer ${env.LUNAL_CUSTOM_API_KEY ?? ''}` },
      signal: AbortSignal.timeout(8_000),
    })
    const listed = response.ok ? ((await response.json()) as { data?: { id?: unknown }[] }).data : undefined
    for (const model of listed ?? []) if (typeof model.id === 'string' && model.id) ids.add(model.id)
  } catch {
    // No list: the model named in Settings, if any.
  }
  if (env.LUNAL_CUSTOM_MODEL) ids.add(env.LUNAL_CUSTOM_MODEL)
  return {
    npm: '@ai-sdk/openai-compatible',
    name: 'OpenAI-compatible',
    options: { baseURL, apiKey: '{env:LUNAL_CUSTOM_API_KEY}' },
    models: Object.fromEntries([...ids].map((id) => [id, { name: id }])),
  }
}

export const opencodeDriver: DriverFactory = (setup) => {
  let proc: Subprocess<'ignore', 'pipe', 'pipe'> | null = null
  let client: OpencodeClient | null = null
  let ready: Promise<void> | null = null
  let events: AbortController | null = null
  let sessionId = setup.sessionId ?? null
  const stderr = new StderrTail()

  // The current run.
  let emit: Emit = () => {}
  let access: AccessMode = 'full'
  let finish: ((outcome: RunOutcome) => void) | null = null
  let stopping = false
  let running = false
  /** The agent's messages in this run: only their parts are steps. */
  let messages = new Set<string>()
  let steps = new Map<string, StepKind>()
  let closed = new Set<string>()
  /** What each tool call was given, by its call id: a permission request leaves it out. */
  let inputs = new Map<string, Json>()
  let todoId: string | null = null
  let spent = { input: 0, output: 0, cached: 0, cost: 0 }
  const requests = new Requests(() => emit)
  const tools = new ToolBridge(() => access)

  /** The server's client, once it's up. */
  const sdk = () => {
    if (!client) throw new Error('OpenCode isn’t running.')
    return client
  }

  const closeStep = (id: string, state: 'ok' | 'failed' | 'refused', error?: string) => {
    if (closed.has(id) || !steps.has(id)) return
    closed.add(id)
    emit({ type: 'step.close', stepId: id, state, error })
  }

  const onPart = (part: Json) => {
    const id = str(part.id)
    switch (part.type) {
      case 'text':
      case 'reasoning': {
        if (part.synthetic === true) return
        const kind = part.type === 'text' ? 'reply' : 'thought'
        if (!steps.has(id)) {
          steps.set(id, kind)
          emit({ type: 'step.open', stepId: id, body: { kind, text: str(part.text) } })
        } else emit({ type: 'step.update', stepId: id, body: { kind, text: str(part.text) } })
        if ((part.time as Json | undefined)?.end) closeStep(id, 'ok')
        return
      }
      case 'tool': {
        const state = (part.state ?? {}) as Json
        const tool = str(part.tool)
        const input = (state.input ?? {}) as Json
        if (state.status !== 'pending') inputs.set(str(part.callID), input)
        if (tool === 'todowrite') {
          const items = todos(input.todos)
          if (!items.length) return
          if (!todoId) {
            todoId = id
            steps.set(id, 'todo')
            emit({ type: 'step.open', stepId: id, body: { kind: 'todo', items } })
          } else emit({ type: 'step.update', stepId: todoId, body: { kind: 'todo', items } })
          return
        }
        const body = stepOf(tool, input)
        if (!steps.has(id)) {
          // Pending parts don't have their input yet: wait for it.
          if (state.status === 'pending') return
          steps.set(id, body.kind)
          emit({ type: 'step.open', stepId: id, body })
        } else if (state.status === 'running') emit({ type: 'step.update', stepId: id, body: { ...body } })
        if (state.status === 'completed') {
          const kind = steps.get(id)!
          if (kind === 'shell' || kind === 'tool' || kind === 'delegate')
            emit({ type: 'step.update', stepId: id, body: { kind, output: str(state.output) } })
          closeStep(id, 'ok')
        } else if (state.status === 'error') {
          const error = str(state.error)
          closeStep(id, /reject|denied|permission/i.test(error) ? 'refused' : 'failed', error.slice(0, 500))
        }
        return
      }
      case 'step-finish': {
        const tokens = (part.tokens ?? {}) as Json
        const cache = (tokens.cache ?? {}) as Json
        spent = {
          input: spent.input + (Number(tokens.input) || 0) + (Number(cache.read) || 0) + (Number(cache.write) || 0),
          output: spent.output + (Number(tokens.output) || 0),
          cached: spent.cached + (Number(cache.read) || 0),
          cost: spent.cost + (Number(part.cost) || 0),
        }
        emit({
          type: 'usage',
          usage: {
            inputTokens: spent.input,
            outputTokens: spent.output,
            cachedTokens: spent.cached || undefined,
            costUsd: spent.cost || undefined,
          },
        })
        return
      }
    }
  }

  const onEvent = (event: Json) => {
    const props = (event.properties ?? {}) as Json
    const of = str(props.sessionID) || str((props.info as Json | undefined)?.sessionID) || str((props.part as Json | undefined)?.sessionID)
    if (!running || of !== sessionId) return
    switch (event.type) {
      case 'message.updated': {
        const info = (props.info ?? {}) as Json
        if (info.role === 'assistant') messages.add(str(info.id))
        return
      }
      case 'message.part.updated': {
        const part = (props.part ?? {}) as Json
        if (messages.has(str(part.messageID))) onPart(part)
        return
      }
      case 'message.part.delta': {
        const id = str(props.partID)
        const kind = steps.get(id)
        if (kind === 'reply' || kind === 'thought') emit({ type: 'step.stream', stepId: id, field: 'text', chunk: str(props.delta) })
        return
      }
      case 'permission.asked':
        return void permission(props)
      case 'question.asked':
        return void question(props)
      case 'session.error': {
        const error = (props.error ?? {}) as Json
        const name = str(error.name)
        if (name === 'MessageAbortedError' || stopping) return finish?.({ result: 'stopped' })
        return finish?.({ result: 'failed', error: str((error.data as Json | undefined)?.message) || name || 'OpenCode failed.' })
      }
      case 'session.idle':
        return finish?.(stopping ? { result: 'stopped' } : { result: 'done' })
      case 'session.status': {
        const status = (props.status ?? {}) as Json
        if (status.type === 'retry') emit({ type: 'notice', level: 'warning', text: str(status.message) || 'Retrying…' })
        return
      }
    }
  }

  const permission = async (request: Json) => {
    const id = str(request.id)
    if (access === 'full')
      return sdk()
        .permission.reply({ requestID: id, reply: 'always' })
        .catch(() => {})
    const kind = str(request.permission)
    if (goesAhead(kind, access))
      return sdk()
        .permission.reply({ requestID: id, reply: 'once' })
        .catch(() => {})
    const callId = str((request.tool as Json | undefined)?.callID)
    const patterns = Array.isArray(request.patterns) ? (request.patterns as string[]) : []
    // The call itself, with what it was given, comes a moment after the ask.
    for (let waited = 0; lunalToolName(kind) && !inputs.has(callId) && waited < 1000; waited += 20) await Bun.sleep(20)
    const reply: RequestReply | null = await requests.ask({
      id,
      stepId: callId || undefined,
      kind: 'permission',
      action: kind === 'bash' ? 'shell' : EDIT_TOOLS.has(kind) || kind === 'edit' ? 'edit' : 'tool',
      summary: describeLunalTool(kind, inputs.get(callId)) ?? (patterns.join(' ') || kind),
    })
    const decision = reply?.kind === 'permission' ? reply.decision : 'deny'
    await sdk()
      .permission.reply({ requestID: id, reply: decision === 'allow' ? 'once' : decision === 'allow-always' ? 'always' : 'reject' })
      .catch(() => {})
  }

  const question = async (request: Json) => {
    const id = str(request.id)
    const answers: string[][] = []
    for (const [index, item] of ((Array.isArray(request.questions) ? request.questions : []) as Json[]).entries()) {
      const options = (Array.isArray(item.options) ? item.options : []) as Json[]
      const text = str(item.question)
      const reply = await requests.ask(
        options.length
          ? {
              id: `${id}:${index}`,
              kind: 'choice',
              question: text,
              multiple: item.multiple === true,
              options: options.map((option) => ({
                id: str(option.label),
                label: str(option.label),
                hint: str(option.description) || undefined,
              })),
            }
          : { id: `${id}:${index}`, kind: 'text', question: text },
      )
      if (!reply)
        return void sdk()
          .question.reject({ requestID: id })
          .catch(() => {})
      answers.push(reply.kind === 'choice' ? reply.chosen : reply.kind === 'text' ? [reply.text] : [])
    }
    await sdk()
      .question.reply({ requestID: id, answers })
      .catch(() => {})
  }

  /** Reads the server's event stream until it ends or the conversation closes. */
  const follow = async () => {
    events = new AbortController()
    const subscription = await sdk().event.subscribe({}, { signal: events.signal })
    void (async () => {
      try {
        for await (const event of subscription.stream) onEvent(event as unknown as Json)
      } catch {
        // Closed.
      }
    })()
  }

  const start = async () => launch(await customProvider(setup.env), await tools.command())

  /** Starts the server, clearing a failed start (and its child) so the next run retries. */
  const ensureReady = () => {
    if (proc && ready) return ready
    const starting = start()
    ready = starting
    void starting.catch(() => {
      // Only this start's failure: a newer one may have replaced it.
      if (ready !== starting) return
      ready = null
      proc?.kill()
      proc = null
    })
    return starting
  }

  const launch = (provider: Json | null, bridge: BridgeCommand | null) => {
    const child = Bun.spawn(commandLine(['opencode', 'serve', '--port', '0', '--hostname', '127.0.0.1'], setup.env.PATH), {
      cwd: setup.cwd,
      // It asks before edits, commands and fetches; in full access the driver says yes to each by itself.
      env: {
        ...process.env,
        ...setup.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          permission: {
            edit: 'ask',
            bash: 'ask',
            webfetch: 'ask',
            [`${SERVER}_*`]: 'ask',
            ...Object.fromEntries(LOOKING_TOOLS.map((name) => [`${SERVER}_${name}`, 'allow'])),
          },
          ...(bridge && {
            mcp: { [SERVER]: { type: 'local', command: [bridge.command, ...bridge.args], environment: bridge.env, timeout: 120_000 } },
          }),
          ...(provider && { provider: { custom: provider } }),
        }),
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    proc = child
    void (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of child.stderr) stderr.push(decoder.decode(chunk, { stream: true }))
    })()
    void child.exited.then(() => {
      if (proc !== child) return
      proc = null
      ready = null
      client = null
      events?.abort()
      requests.drop()
      finish?.(stopping ? { result: 'stopped' } : { result: 'failed', error: `OpenCode stopped${stderr.last ? `: ${stderr.last}` : '.'}` })
    })
    // It says where it listens once it's up.
    return (async () => {
      const decoder = new TextDecoder()
      let text = ''
      const reader = child.stdout.getReader()
      const deadline = Date.now() + 30_000
      for (;;) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) break
        // A stalled read (the server never says where it listens) must not outlive the deadline.
        let timedOut = false
        const { value, done } = await Promise.race([
          reader.read(),
          Bun.sleep(remaining).then(() => {
            timedOut = true
            return { value: undefined, done: true }
          }),
        ])
        if (done || timedOut) break
        text += decoder.decode(value, { stream: true })
        const match = /listening on (http:\/\/[^\s]+)/.exec(text)
        if (match) {
          client = createOpencodeClient({ baseUrl: match[1]!.replace(/\/$/, ''), throwOnError: true })
          // Keep draining its output.
          void (async () => {
            for (;;) if ((await reader.read()).done) break
          })()
          await follow()
          return
        }
      }
      throw new Error(`OpenCode didn’t start${stderr.last ? `: ${stderr.last}` : '.'}`)
    })()
  }

  /** OpenCode's commands (its own, the project's, skills): listed once per conversation, run by name. */
  const commandNames = new Set<string>()
  let commandsRead = false
  const readCommands = async () => {
    if (commandsRead || !client) return
    commandsRead = true
    const answer = await Promise.race([
      sdk()
        .command.list()
        .catch(() => null),
      Bun.sleep(5_000).then(() => null),
    ])
    const listed = ((answer as { data?: unknown[] } | null)?.data ?? []) as { name: string; description?: string; hints?: string[] }[]
    const commands: AgentCommand[] = listed
      .filter((command) => command.name)
      .map((command) => ({
        name: command.name,
        description: command.description || undefined,
        hint: command.hints?.join(' ') || undefined,
      }))
    for (const command of commands) commandNames.add(command.name)
    if (commands.length) emit({ type: 'commands', commands })
  }

  /** Signed in with a plan (a ChatGPT or Copilot login in its own folder), not an API key. */
  const onPlan = !!setup.env.XDG_DATA_HOME

  /** Once per conversation: the models of every provider OpenCode has a key for, as "provider/model". */
  let modelsRead = false
  /** The first of them: what the model picker shows when none is picked, so it's what runs. */
  let firstModel: string | undefined
  const readModels = async () => {
    if (modelsRead || !client) return
    modelsRead = true
    const answer = await Promise.race([
      sdk()
        .config.providers()
        .catch(() => null),
      Bun.sleep(5_000).then(() => null),
    ])
    type Model = { id: string; name?: string; variants?: Record<string, unknown>; options?: { serviceTier?: string } }
    const listed = ((answer as { data?: { providers?: unknown[] } } | null)?.data?.providers ?? []) as {
      id: string
      name?: string
      models?: Record<string, Model>
    }[]
    // On a key, just its provider's models (OpenCode also lists its free ones, and an
    // OpenCode key lists both Go's and Zen's); all of them if that leaves none.
    const only = setup.env.LUNAL_OPENCODE_PROVIDER
    const providers = only && listed.some((provider) => provider.id === only) ? listed.filter((provider) => provider.id === only) : listed
    const models: AgentModel[] = providers.flatMap((provider) =>
      Object.values(provider.models ?? {})
        // A plan can't use the flex tier (only API keys can): those fail with "Unsupported service_tier".
        .filter((model) => !(onPlan && model.options?.serviceTier === 'flex'))
        .map((model) => ({
          id: `${provider.id}/${model.id}`,
          label: model.name || model.id,
          description: provider.name || provider.id,
          efforts: Object.keys(model.variants ?? {}),
        })),
    )
    firstModel = models[0]?.id
    if (models.length) emit({ type: 'models', models })
  }

  const driver: Driver = {
    async run(request: RunRequest) {
      emit = request.emit
      access = request.access
      stopping = false
      messages = new Set()
      steps = new Map()
      closed = new Set()
      inputs = new Map()
      todoId = null
      spent = { input: 0, output: 0, cached: 0, cost: 0 }
      const outcome = new Promise<RunOutcome>((resolve) => {
        finish = (value) => {
          finish = null
          running = false
          resolve(value)
        }
      })
      /** Stopped before the prompt went: settle the run and let it go. */
      const stopped = async () => {
        const result = await outcome
        requests.drop()
        return result
      }
      try {
        // A stop during startup settles the run without waiting for the server to come up.
        await Promise.race([ensureReady(), outcome])
        if (stopping) return stopped()
        if (sessionId) {
          // Still there? (Not after a new sandbox.)
          const found = await sdk()
            .session.get({ sessionID: sessionId })
            .then(
              () => true,
              () => false,
            )
          if (!found) sessionId = null
        }
        if (!sessionId) {
          const created = await sdk().session.create({})
          sessionId = created.data?.id ?? null
          if (!sessionId) throw new Error('OpenCode didn’t open a session.')
        }
        if (sessionId !== setup.sessionId) emit({ type: 'run.session', sessionId })
        // None picked: the one the picker shows (OpenCode's own pick can be one the plan can't use).
        if (!request.model) await readModels()
        const chosen = request.model ?? firstModel
        const slash = chosen?.indexOf('/') ?? -1
        const model = chosen && slash > 0 ? { providerID: chosen.slice(0, slash), modelID: chosen.slice(slash + 1) } : undefined
        const parts = request.parts.map((part) =>
          part.kind === 'text'
            ? { type: 'text' as const, text: part.text }
            : part.kind === 'file'
              ? { type: 'text' as const, text: `@${part.path}` }
              : { type: 'file' as const, mime: part.mime, url: `data:${part.mime};base64,${part.base64}` },
        )
        if (stopping) return stopped()
        running = true
        // "/name arguments" for one of OpenCode's commands runs it; the reply streams in like any other.
        await readCommands()
        const text = request.parts.length === 1 && request.parts[0]!.kind === 'text' ? request.parts[0]!.text.trim() : ''
        const invoked = /^\/(\S+)\s*([\s\S]*)$/.exec(text)
        if (invoked && commandNames.has(invoked[1]!)) {
          void sdk()
            .session.command({
              sessionID: sessionId,
              command: invoked[1]!,
              arguments: invoked[2]!,
              agent: AGENT[request.access],
              ...(model ? { model: chosen! } : {}),
              ...(request.effort ? { variant: request.effort } : {}),
            })
            .catch((error: unknown) => finish?.({ result: 'failed', error: reason(error) }))
        } else
          await sdk().session.promptAsync({
            sessionID: sessionId,
            parts,
            agent: AGENT[request.access],
            ...(model ? { model } : {}),
            ...(request.effort ? { variant: request.effort } : {}),
          })
      } catch (error) {
        finish?.({ result: 'failed', error: reason(error) })
      }
      const result = await outcome
      for (const id of steps.keys()) closeStep(id, result.result === 'done' ? 'ok' : 'failed')
      requests.drop()
      await readModels()
      return result
    },
    async steer(parts: PromptPart[]) {
      if (!running || stopping || !client || !sessionId) return false
      const files = parts.flatMap((part) =>
        part.kind === 'image' ? [{ uri: `data:${part.mime};base64,${part.base64}`, name: 'image' }] : [],
      )
      try {
        // Into the agent loop that's running, at its next step (its newer session API).
        await client.v2.session.prompt({
          sessionID: sessionId,
          prompt: { text: promptText(parts.filter((part) => part.kind !== 'image')), ...(files.length ? { files } : {}) },
          delivery: 'steer',
        })
        return true
      } catch {
        return false
      }
    },
    stop() {
      stopping = true
      requests.drop()
      if (client && sessionId) void client.session.abort({ sessionID: sessionId }).catch(() => finish?.({ result: 'stopped' }))
      else finish?.({ result: 'stopped' })
    },
    reply(requestId, reply) {
      requests.answer(requestId, reply)
    },
    close() {
      requests.drop()
      tools.close()
      events?.abort()
      proc?.kill()
      proc = null
      // A run in flight is abandoned: settle it so its turn ends and its timers go.
      finish?.({ result: 'stopped' })
    },
    async discover(report) {
      emit = report
      // Its server, signed in: it lists models and commands without a session.
      if (!proc || !ready) ready = start()
      await ready
      await Promise.all([readModels(), readCommands()])
    },
  }
  return driver
}
