import { existsSync } from 'node:fs'
import type { AgentSession, AgentSessionEvent, ExtensionFactory, ModelRegistry, ToolDefinition } from '@mariozechner/pi-coding-agent'
import type { AccessMode, AgentCommand, AgentModel, PromptPart, StepBody, StepKind } from '@lunal/shared'
import { promptText, reason, Requests, type Driver, type DriverFactory, type Emit, type RunOutcome } from './driver.ts'
import { describeLunalTool, goesAhead, lunalStep, lunalTools } from './lunal-tools.ts'
import { loadSdk, sdkEnvironment } from './sdk.ts'

/*
 * Pi through its SDK, which runs Pi's agent in the daemon's own process: a
 * session per chat (saved to a file, which is its id), a prompt per run. Its
 * events stream the reply and thinking, its tool calls and their output, and
 * usage. Pi never asks before it acts, so confirm access asks the user from a
 * hook on each tool call, and plan access refuses everything but reading.
 * Like Cursor's, the SDK is installed in the sandbox with npm and loaded from
 * there rather than built into the daemon.
 */

type Json = Record<string, unknown>
type PiSdk = typeof import('@mariozechner/pi-coding-agent')
const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** The SDK, from the sandbox's global npm packages, or its newest update. */
const load = (env: Record<string, string | undefined>) =>
  loadSdk<PiSdk>(env, '@mariozechner/pi-coding-agent/dist/index.js', 'Pi isn’t installed in the sandbox.')

const TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']
const READS = new Set(['read', 'grep', 'find', 'ls'])
const EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])

/** A tool call as a step, from the tool's name and arguments. */
const stepOf = (name: string, input: Json): StepBody => {
  const path = str(input.path)
  switch (name) {
    case 'bash':
      return { kind: 'shell', command: str(input.command), output: '' }
    case 'read':
      return { kind: 'read', paths: [path] }
    case 'write':
      return { kind: 'edit', changes: [{ path, op: 'create' }] }
    case 'edit':
      return { kind: 'edit', changes: [{ path, op: 'modify' }] }
    case 'grep':
      return { kind: 'find', scope: 'code', query: str(input.pattern) }
    case 'find':
      return { kind: 'find', scope: 'files', query: str(input.pattern) }
    case 'ls':
      return { kind: 'find', scope: 'files', query: path || '.' }
    default:
      return lunalStep(name, input) ?? { kind: 'tool', name, input, output: '' }
  }
}

/** A tool result's text. */
const resultText = (result: unknown): string => {
  const content = (result as { content?: unknown } | null)?.content
  if (!Array.isArray(content)) return typeof result === 'string' ? result : ''
  return (content as Json[]).map((part) => (part.type === 'text' ? str(part.text) : '')).join('\n')
}

export const piDriver: DriverFactory = (setup) => {
  let session: AgentSession | null = null
  let sessionFile = setup.sessionId ?? null
  let unsubscribe: (() => void) | null = null
  let seq = 0

  // The current run.
  let emit: Emit = () => {}
  let access: AccessMode = 'full'
  let stopping = false
  let steps = new Map<string, StepKind>()
  let closed = new Set<string>()
  let writing: { id: string; kind: 'reply' | 'thought' } | null = null
  let spent = { input: 0, output: 0, cached: 0 }
  let failure: string | null = null
  const requests = new Requests(() => emit)

  const closeStep = (id: string, state: 'ok' | 'failed' | 'refused', error?: string) => {
    if (closed.has(id) || !steps.has(id)) return
    closed.add(id)
    emit({ type: 'step.close', stepId: id, state, error })
  }

  const endWriting = () => {
    if (writing) closeStep(writing.id, 'ok')
    writing = null
  }

  const write = (kind: 'reply' | 'thought', text: string) => {
    if (!text) return
    if (writing?.kind !== kind) {
      endWriting()
      writing = { id: `${kind}-${++seq}`, kind }
      steps.set(writing.id, kind)
      emit({ type: 'step.open', stepId: writing.id, body: { kind, text } })
    } else emit({ type: 'step.stream', stepId: writing.id, field: 'text', chunk: text })
  }

  /** Before each tool runs: plan access refuses all but reads; confirm access asks the user. */
  const gate: ExtensionFactory = (pi) => {
    pi.on('tool_call', async (event) => {
      const name = event.toolName
      if (READS.has(name) || access === 'full' || goesAhead(name, access)) return undefined
      if (access === 'plan') return { block: true, reason: 'Plan mode: only reading is allowed. Describe the change instead of making it.' }
      const input = (event.input ?? {}) as Json
      const reply = await requests.ask({
        id: `permission-${event.toolCallId}`,
        stepId: event.toolCallId,
        kind: 'permission',
        action: name === 'bash' ? 'shell' : name === 'edit' || name === 'write' ? 'edit' : 'tool',
        summary: name === 'bash' ? str(input.command) : (describeLunalTool(name, input) ?? (str(input.path) || name)),
      })
      const decision = reply?.kind === 'permission' ? reply.decision : 'deny'
      if (decision === 'allow-always') {
        // Pi has no rules to remember it by; this chat stops asking.
        access = 'full'
        return undefined
      }
      return decision === 'allow' ? undefined : { block: true, reason: 'The user declined this.' }
    })
  }

  /** The user's terminals and the desktop: Pi takes no MCP servers, so they go in as its own tools. */
  const ours = lunalTools(() => access).map(({ name, description, schema, run }): ToolDefinition => ({
    name,
    label: name.replace(/_/g, ' '),
    description,
    promptSnippet: description,
    // Pi's TypeBox schemas are JSON Schema, and it checks plain ones too.
    parameters: schema as unknown as ToolDefinition['parameters'],
    execute: async (_id, params) => {
      const { content, isError } = await run(params)
      // A tool of Pi's fails by throwing.
      if (isError) throw new Error(content.map((part) => (part.type === 'text' ? part.text : '')).join('\n'))
      return { content, details: undefined }
    },
  }))

  const onEvent = (event: AgentSessionEvent) => {
    switch (event.type) {
      case 'message_update': {
        const update = event.assistantMessageEvent
        if (update.type === 'text_delta') write('reply', update.delta)
        else if (update.type === 'thinking_delta') write('thought', update.delta)
        return
      }
      case 'message_end': {
        const message = event.message as unknown as Json
        if (message.role !== 'assistant') return
        endWriting()
        const usage = (message.usage ?? {}) as Json
        spent = {
          input: spent.input + (Number(usage.input) || 0) + (Number(usage.cacheRead) || 0) + (Number(usage.cacheWrite) || 0),
          output: spent.output + (Number(usage.output) || 0),
          cached: spent.cached + (Number(usage.cacheRead) || 0),
        }
        emit({ type: 'usage', usage: { inputTokens: spent.input, outputTokens: spent.output, cachedTokens: spent.cached || undefined } })
        if (message.stopReason === 'error') failure = str(message.errorMessage) || 'The model returned an error.'
        return
      }
      case 'tool_execution_start': {
        endWriting()
        const body = stepOf(event.toolName, (event.args ?? {}) as Json)
        steps.set(event.toolCallId, body.kind)
        emit({ type: 'step.open', stepId: event.toolCallId, body })
        return
      }
      case 'tool_execution_end': {
        const kind = steps.get(event.toolCallId)
        if (!kind) return
        const output = resultText(event.result)
        if (output && (kind === 'shell' || kind === 'tool')) emit({ type: 'step.update', stepId: event.toolCallId, body: { kind, output } })
        if (!event.isError) return closeStep(event.toolCallId, 'ok')
        closeStep(event.toolCallId, /declined|plan mode|blocked/i.test(output) ? 'refused' : 'failed', output.slice(0, 500))
        return
      }
      case 'auto_retry_start':
        emit({
          type: 'notice',
          level: 'warning',
          text: `The model failed (${event.errorMessage.slice(0, 200)}); retrying, attempt ${event.attempt} of ${event.maxAttempts}.`,
        })
        return
      case 'compaction_start':
        emit({ type: 'notice', level: 'info', text: 'Compacting the conversation to free up context.' })
        return
    }
  }

  const open = async (model: string | undefined) => {
    const env = sdkEnvironment(setup.env)
    // Pi reads provider keys from the environment. Keep SDK location overrides
    // local to this lookup so the next chat doesn't inherit this agent's npm config.
    for (const [name, value] of Object.entries(setup.env)) {
      if (/^(npm_config_.*|LUNAL_SDK_ROOT|PREFIX|DESTDIR|PATH)$/i.test(name)) continue
      process.env[name] = value
    }
    // A plan login's folder, or Pi's own when this key is an API key (an earlier chat may have set one).
    if (!setup.env.PI_CODING_AGENT_DIR) delete process.env.PI_CODING_AGENT_DIR
    const pi = await load(env)
    const agentDir = pi.getAgentDir()
    const authStorage = pi.AuthStorage.create()
    const modelRegistry = pi.ModelRegistry.create(authStorage)
    const resourceLoader = new pi.DefaultResourceLoader({ cwd: setup.cwd, agentDir, extensionFactories: [gate] })
    await resourceLoader.reload()
    const resume = sessionFile && existsSync(sessionFile)
    const result = await pi.createAgentSession({
      cwd: setup.cwd,
      agentDir,
      authStorage,
      modelRegistry,
      resourceLoader,
      tools: [...TOOLS, ...ours.map((tool) => tool.name)],
      customTools: ours,
      sessionManager: resume ? pi.SessionManager.open(sessionFile!) : pi.SessionManager.create(setup.cwd),
      ...(model ? { model: findModel(modelRegistry, model) } : {}),
    })
    session = result.session
    unsubscribe = session.subscribe(onEvent)
    if (session.sessionFile && session.sessionFile !== sessionFile) {
      sessionFile = session.sessionFile
      emit({ type: 'run.session', sessionId: sessionFile })
    }
  }

  /** Once per conversation: the models Pi can use with the keys it has. */
  let modelsRead = false
  const readModels = () => {
    if (modelsRead || !session) return
    modelsRead = true
    try {
      const models: AgentModel[] = session.modelRegistry
        .getAvailable()
        .map((model) => ({ id: `${model.provider}/${model.id}`, label: model.name || model.id, efforts: model.reasoning ? undefined : [] }))
      if (models.length) emit({ type: 'models', models })
    } catch {
      // No list: the picker keeps its own.
    }
  }

  /** Once per conversation: Pi's prompt templates ("/name") and skills ("/skill:name"), which its prompt expands. */
  let commandsRead = false
  const readCommands = () => {
    if (commandsRead || !session) return
    commandsRead = true
    try {
      const commands: AgentCommand[] = [
        ...session.promptTemplates.map((template) => ({
          name: template.name,
          description: template.description || undefined,
          hint: template.argumentHint || undefined,
        })),
        ...session.resourceLoader
          .getSkills()
          .skills.map((skill) => ({ name: `skill:${skill.name}`, description: skill.description || undefined })),
      ]
      if (commands.length) emit({ type: 'commands', commands })
    } catch {
      // No list: typing a command still works.
    }
  }

  /** A model by "provider/id", or by id alone. */
  const findModel = (registry: ModelRegistry, name: string) => {
    const slash = name.indexOf('/')
    const found =
      (slash > 0 ? registry.find(name.slice(0, slash), name.slice(slash + 1)) : undefined) ??
      registry.getAll().find((model) => model.id === name)
    if (!found) throw new Error(`Pi doesn’t know the model “${name}”. Use provider/model, like anthropic/claude-sonnet-4-5.`)
    return found
  }

  const imagesOf = (parts: PromptPart[]) =>
    parts.flatMap((part) => (part.kind === 'image' ? [{ type: 'image' as const, data: part.base64, mimeType: part.mime }] : []))

  const driver: Driver = {
    async run(request) {
      emit = request.emit
      access = request.access
      stopping = false
      steps = new Map()
      closed = new Set()
      writing = null
      failure = null
      spent = { input: 0, output: 0, cached: 0 }
      let outcome: RunOutcome
      try {
        if (!session) await open(request.model)
        const current = session!
        if (request.model && `${current.model?.provider}/${current.model?.id}` !== request.model && current.model?.id !== request.model) {
          await current.setModel(findModel(current.modelRegistry, request.model))
        }
        if (request.effort && EFFORTS.has(request.effort))
          current.setThinkingLevel(request.effort as Parameters<AgentSession['setThinkingLevel']>[0])
        if (!current.model) throw new Error('No model is available: check the provider key.')
        const images = imagesOf(request.parts)
        // Stopped before there was a turn to stop.
        if (stopping) throw new Error('Stopped.')
        await current.prompt(promptText(request.parts), images.length ? { images } : {})
        outcome = stopping ? { result: 'stopped' } : failure ? { result: 'failed', error: `Pi: ${failure}` } : { result: 'done' }
      } catch (error) {
        outcome = stopping ? { result: 'stopped' } : { result: 'failed', error: `Pi: ${reason(error)}` }
      }
      endWriting()
      for (const id of steps.keys()) closeStep(id, outcome.result === 'done' ? 'ok' : 'failed')
      requests.drop()
      readModels()
      readCommands()
      return outcome
    },
    async warm(request) {
      emit = request.emit
      access = request.access
      if (!session) await open(request.model)
    },
    async steer(parts) {
      const current = session
      // Taken in after the tool calls running now, before the model's next call; the prompt goes on until it has.
      if (!current?.isStreaming || stopping) return false
      try {
        const images = imagesOf(parts)
        await current.steer(promptText(parts), images.length ? images : undefined)
        return true
      } catch {
        return false
      }
    },
    stop() {
      stopping = true
      requests.drop()
      void session?.abort().catch(() => {})
    },
    reply(requestId, reply) {
      return requests.answer(requestId, reply)
    },
    close() {
      requests.drop()
      unsubscribe?.()
      session?.dispose()
      session = null
    },
    async discover(report) {
      emit = report
      // A session with Pi's own default model: its registry knows what the keys can use.
      if (!session) await open(undefined)
      readModels()
      readCommands()
    },
  }
  return driver
}
