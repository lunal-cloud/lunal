import type {
  AccessMode,
  AgentCommand,
  AgentModel,
  FileChange,
  PromptPart,
  RequestReply,
  StepBody,
  StepKind,
  TodoItem,
} from '@lunal/shared'
import {
  DISCOVER_WAIT_MS,
  historyPreamble,
  promptText,
  reason,
  Requests,
  type Driver,
  type DriverFactory,
  type Emit,
  type RunOutcome,
  type RunRequest,
} from './driver.ts'
import { LineRpc, RpcError, spawnAgent } from './line-rpc.ts'
import { describeLunalTool, goesAhead, lunalStep, lunalToolName, SERVER } from './lunal-tools.ts'
import { ToolBridge } from './tool-bridge.ts'

/*
 * Any agent that speaks ACP (the Agent Client Protocol): Gemini CLI, Qwen
 * Code, Copilot, Cursor, Goose, Kimi, Kiro… JSON-RPC over stdio. A
 * conversation is one ACP session; each run is a session/prompt. We don't
 * offer the agent our file system or terminals: it uses its own, in the
 * sandbox. The user's terminals and the desktop it gets as an MCP server.
 *
 * ACP itself can't add to a prompt turn while it runs. Agents that advertise
 * the `_session/steering` extension (initialize's `_meta.steering.supported`)
 * take steers through it. Qwen Code instead asks its client for queued input
 * between tool batches (`craft/drainMidTurnQueue`): steers wait for that
 * ask. Kiro and Goose have their own methods they don't advertise (Kiro's
 * `_session/steer`; Goose's `_goose/unstable/session/steer`, for the run it
 * names in `session_info_update`). Any way, one the turn ends without goes as
 * the run's next turn. An agent with no way at all (Gemini, Kimi…) has its
 * turn stopped, and the steer starts the next one at once.
 */

type Json = Record<string, unknown>
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const PROTOCOL_VERSION = 1

/** A mode an agent offers that fits each access level, by the names agents use. */
const MODE_HINTS: Record<AccessMode, RegExp> = {
  full: /yolo|bypass|full|auto|accept.?all|dangerous/i,
  confirm: /^(default|ask|normal|manual|confirm)/i,
  plan: /plan|read.?only|architect/i,
}

/** Text of ACP content: a block, or tool call content entries. */
const textOf = (content: unknown): string => {
  if (!content) return ''
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join('\n')
  const item = content as Json
  if (item.type === 'text') return str(item.text)
  if (item.type === 'content') return textOf(item.content)
  if (item.type === 'resource') return str((item.resource as Json | undefined)?.text)
  return ''
}

const diffChanges = (content: unknown, kind: string): FileChange[] =>
  (Array.isArray(content) ? (content as Json[]) : [])
    .filter((entry) => entry.type === 'diff')
    .map((entry) => ({
      path: str(entry.path),
      op: kind === 'delete' ? 'delete' : entry.oldText === null || entry.oldText === undefined ? 'create' : 'modify',
    }))

const pathsOf = (call: Json) =>
  (Array.isArray(call.locations) ? (call.locations as Json[]) : []).map((location) => str(location.path)).filter(Boolean)

/** What a tool call was given: some agents (Gemini) only say it as text, in its content. */
const inputOf = (call: Json): unknown => {
  if (call.rawInput !== undefined && call.rawInput !== null) return call.rawInput
  try {
    const input = JSON.parse(textOf(call.content)) as unknown
    return input && typeof input === 'object' ? input : undefined
  } catch {
    return undefined
  }
}

/** A call's tool: one of ours by its name where the agent gives it (Qwen's title is only the input), else its title. */
const nameOf = (call: Json) => {
  const tool = str(((call._meta ?? {}) as Json).toolName)
  return lunalToolName(tool) ? tool : str(call.title)
}

/** A tool call as a step, from its kind. */
const stepOf = (call: Json): StepBody => {
  const title = str(call.title)
  const ours = lunalStep(nameOf(call), inputOf(call))
  if (ours) return ours
  const input = (call.rawInput ?? {}) as Json
  switch (call.kind) {
    case 'read':
      return { kind: 'read', paths: pathsOf(call).length ? pathsOf(call) : [title] }
    case 'edit':
    case 'delete':
    case 'move': {
      const changes = diffChanges(call.content, str(call.kind))
      return {
        kind: 'edit',
        changes: changes.length ? changes : pathsOf(call).map((path) => ({ path, op: call.kind === 'delete' ? 'delete' : 'modify' })),
      }
    }
    case 'execute':
      return { kind: 'shell', command: str(input.command) || title, cwd: str(input.cwd) || undefined, output: '' }
    case 'search':
      return { kind: 'find', scope: 'code', query: str(input.pattern) || str(input.query) || title }
    case 'fetch':
      return str(input.url) ? { kind: 'fetch', url: str(input.url) } : { kind: 'find', scope: 'web', query: str(input.query) || title }
    case 'think':
      return { kind: 'thought', text: title }
    default:
      return { kind: 'tool', name: title || 'Tool', input: call.rawInput, output: '' }
  }
}

/** A tool call's update as a step update. */
const updateOf = (call: Json, kind: StepKind): (Partial<StepBody> & { kind: StepKind }) | null => {
  const text = textOf(call.content)
  switch (kind) {
    case 'shell':
    case 'tool':
      return text ? { kind, output: text } : null
    case 'edit': {
      const changes = diffChanges(call.content, str(call.kind))
      return changes.length ? { kind: 'edit', changes } : null
    }
    case 'read': {
      const paths = pathsOf(call)
      return paths.length ? { kind: 'read', paths } : null
    }
    default:
      return null
  }
}

/** An older agent without the method asked for. */
const unknownMethod = (error: unknown) => error instanceof RpcError && error.code === -32601

const closedState = (status: unknown) => (status === 'completed' ? 'ok' : status === 'failed' ? 'failed' : null)

/** What a run's question tool asks (Qwen's ask_user_question, through a permission request). */
type Question = { question?: unknown; header?: unknown; multiSelect?: unknown; options?: { label?: unknown; description?: unknown }[] }

/** The agent's ask for queued input between tool batches (Qwen Code's; some ACP libraries put an underscore before extension methods). */
const DRAIN_METHODS = new Set(['craft/drainMidTurnQueue', '_craft/drainMidTurnQueue'])

export interface AcpOptions {
  /** It asks for queued input between tool batches (craft/drainMidTurnQueue), from the start. */
  midTurnQueue?: boolean
  /** Its mode for each access level, where guessing from the names would pick wrong. */
  modes?: Record<AccessMode, string>
  /** Added to its environment. */
  env?: Record<string, string>
  /** Its own way to steer a running turn, not advertised: Kiro's `_session/steer`, or Goose's `_goose/unstable/session/steer`. */
  steer?: 'kiro' | 'goose'
}

/** Allow options that change more than was asked: a rule saved in the repo, every tool of an MCP server, or a switch out of the mode we put it in. */
const SIDE_EFFECT = /project|server|switch/i

/** Runs an ACP agent: `command` starts it in ACP mode. */
export const acpDriver =
  (command: string[], options: AcpOptions = {}): DriverFactory =>
  (setup) => {
    let rpc: LineRpc | null = null
    let ready: Promise<void> | null = null
    let sessionId: string | null = null
    /** The conversation, for the next prompt, when the session couldn't be loaded. */
    let lostHistory: string | null = null
    let stopping = false
    let modes: { id: string; name: string }[] = []
    let currentMode: string | null = null
    let canLoad = false
    let takesImages = false
    /** It takes `_session/steering`. */
    let steers = false
    /** Goose's running turn, from its session_info_update: its steers must name it. */
    let runId: string | null = null
    /** It asks for queued input between tool batches: steers wait for that. */
    let drains = options.midTurnQueue === true
    /** Steers waiting for the agent to ask for them: each settles true once handed over, false if the turn ends first. */
    let midTurn: { blocks: Json[]; settle: (taken: boolean) => void }[] = []
    let authMethods: { id: string; type?: string }[] = []
    let loading = false
    /** Set once the session's commands update has been reported. Discovery waits for it, but not forever. */
    let commandsSeen = false
    let commandsReady: (() => void) | null = null

    // The current run.
    let emit: Emit = () => {}
    let access: AccessMode = 'full'
    let finish: ((outcome: RunOutcome) => void) | null = null
    let kinds = new Map<string, StepKind>()
    /** What each call was given, for a permission request that leaves it out (Kimi's). */
    let inputs = new Map<string, unknown>()
    /** Calls shown as one of ours. */
    let ours = new Set<string>()
    /** The reply or thought being streamed into, until another step comes between. */
    let streaming: { id: string; kind: 'reply' | 'thought' } | null = null
    let counter = 0
    let todoId: string | null = null
    const requests = new Requests(() => emit)
    const tools = new ToolBridge(() => access)

    const endStreaming = () => {
      if (streaming) emit({ type: 'step.close', stepId: streaming.id, state: 'ok' })
      streaming = null
    }

    /** A call that only later says it's one of ours (Qwen's, made through its tool_call): its step says so from then. */
    const name = (id: string, call: Json) => {
      if (ours.has(id)) return
      if (call.rawInput !== undefined && call.rawInput !== null) inputs.set(id, call.rawInput)
      const body = lunalStep(nameOf(call), inputs.get(id))
      if (!body) return
      ours.add(id)
      emit({ type: 'step.update', stepId: id, body })
    }

    const chunk = (kind: 'reply' | 'thought', text: string) => {
      if (!text) return
      if (streaming?.kind !== kind) {
        endStreaming()
        streaming = { id: `${kind}-${++counter}`, kind }
        emit({ type: 'step.open', stepId: streaming.id, body: { kind, text } })
        return
      }
      emit({ type: 'step.stream', stepId: streaming.id, field: 'text', chunk: text })
    }

    const onNotification = (method: string, raw: unknown) => {
      if (method !== 'session/update') return
      const params = (raw ?? {}) as Json
      const update = (params.update ?? {}) as Json
      // The agent's slash commands: sent when a session opens (or reloads) and when they change.
      if (update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
        const commands: AgentCommand[] = (update.availableCommands as Json[])
          .filter((command) => str(command.name))
          .map((command) => ({
            name: str(command.name).replace(/^\//, ''),
            description: str(command.description) || undefined,
            hint: str((command.input as Json | null)?.hint) || undefined,
          }))
        if (commands.length) {
          commandsSeen = true
          emit({ type: 'commands', commands })
          commandsReady?.()
        }
        return
      }
      if (loading || params.sessionId !== sessionId) return
      switch (update.sessionUpdate) {
        case 'agent_message_chunk':
          return chunk('reply', textOf(update.content))
        case 'agent_thought_chunk':
          return chunk('thought', textOf(update.content))
        case 'tool_call': {
          endStreaming()
          const id = str(update.toolCallId)
          if (kinds.has(id)) return
          inputs.set(id, inputOf(update))
          const body = stepOf(update)
          if (body.kind === 'tool' && body.source) ours.add(id)
          kinds.set(id, body.kind)
          emit({ type: 'step.open', stepId: id, body })
          const next = updateOf(update, body.kind)
          if (next) emit({ type: 'step.update', stepId: id, body: next })
          const state = closedState(update.status)
          if (state) emit({ type: 'step.close', stepId: id, state })
          return
        }
        case 'tool_call_update': {
          const id = str(update.toolCallId)
          const kind = kinds.get(id)
          if (!kind) return
          if (kind === 'tool') name(id, update)
          const next = updateOf(update, kind)
          if (next) emit({ type: 'step.update', stepId: id, body: next })
          const state = closedState(update.status)
          if (state) emit({ type: 'step.close', stepId: id, state })
          return
        }
        case 'plan': {
          endStreaming()
          const items: TodoItem[] = (Array.isArray(update.entries) ? (update.entries as Json[]) : []).map((entry) => ({
            text: str(entry.content),
            state: entry.status === 'completed' ? 'done' : entry.status === 'in_progress' ? 'active' : 'pending',
          }))
          if (!todoId) {
            todoId = `todo-${++counter}`
            emit({ type: 'step.open', stepId: todoId, body: { kind: 'todo', items } })
          } else emit({ type: 'step.update', stepId: todoId, body: { kind: 'todo', items } })
          return
        }
        case 'current_mode_update':
          currentMode = str(update.currentModeId) || currentMode
          return
        case 'session_info_update': {
          // Goose names its running turn here (null once it ends); other updates leave it out.
          const goose = (((update._meta ?? {}) as Json).goose ?? {}) as Json
          if ('activeRunId' in goose) runId = str(goose.activeRunId) || null
          return
        }
        case 'usage_update': {
          const used = Number(update.used)
          const size = Number(update.size)
          if (used)
            emit({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0, contextTokens: used, contextLimit: size || undefined } })
          return
        }
      }
    }

    /** Hands the waiting steers to the agent that asked for them, as its queued input. */
    const drain = (params: Json) => {
      drains = true
      const taken = params.sessionId === sessionId && finish ? midTurn.splice(0).filter((item) => item.blocks.length) : []
      for (const item of taken) item.settle(true)
      return { items: taken.map((item) => ({ content: item.blocks })), hasQueuedPrompt: false }
    }

    /** The questions a question tool asks, one at a time; their answers by question number, as Qwen reads them. Null if any goes unanswered. */
    const askQuestions = async (questions: Question[], stepId: string | undefined) => {
      const answers: Record<string, string> = {}
      for (const [index, question] of questions.entries()) {
        const choices = Array.isArray(question.options) ? question.options : []
        const reply = await requests.ask({
          id: `question-${stepId ?? ''}-${++counter}`,
          stepId,
          kind: 'choice',
          question: str(question.question) || str(question.header),
          multiple: question.multiSelect === true,
          options: choices.map((option) => ({
            id: str(option.label),
            label: str(option.label),
            hint: str(option.description) || undefined,
          })),
        })
        if (!reply || reply.kind !== 'choice') return null
        answers[String(index)] = reply.chosen.join(', ')
      }
      return answers
    }

    const onRequest = async (method: string, raw: unknown): Promise<unknown> => {
      const params = (raw ?? {}) as Json
      if (DRAIN_METHODS.has(method)) return drain(params)
      if (method !== 'session/request_permission') throw new RpcError(-32601, `Lunal doesn’t offer ${method}.`)
      const offered = (Array.isArray(params.options) ? params.options : []) as { optionId: string; name: string; kind: string }[]
      /** The first option of the first kind offered, one without side effects where there's a choice. */
      const pick = (kinds: string[]) => {
        for (const kind of kinds) {
          const fits = offered.filter((option) => option.kind === kind)
          const plain = fits.find((option) => !SIDE_EFFECT.test(option.optionId) && !SIDE_EFFECT.test(option.name))
          if (plain ?? fits[0]) return (plain ?? fits[0])!.optionId
        }
        return undefined
      }
      const call = (params.toolCall ?? {}) as Json
      // A question for the user (Qwen's, as a permission request carrying it): asked whatever the access.
      const meta = (call._meta ?? {}) as Json
      if (meta.qwenInteractionKind === 'user_question' && Array.isArray(meta.qwenQuestions)) {
        const answers = await askQuestions(meta.qwenQuestions as Question[], str(call.toolCallId) || undefined)
        const submit = pick(['allow_once', 'allow_always'])
        return answers && submit ? { outcome: { outcome: 'selected', optionId: submit }, answers } : { outcome: { outcome: 'cancelled' } }
      }
      // The ask can be the first word of a call (Gemini's): it's a step from here on.
      const callId = str(call.toolCallId)
      if (callId && !kinds.has(callId) && str(call.title)) {
        endStreaming()
        inputs.set(callId, inputOf(call))
        const body = stepOf(call)
        if (body.kind === 'tool' && body.source) ours.add(callId)
        kinds.set(callId, body.kind)
        emit({ type: 'step.open', stepId: callId, body })
      } else if (kinds.get(callId) === 'tool') name(callId, call)
      const tool = nameOf(call)
      // Everything's allowed in full access, even if the agent asks anyway.
      // One of ours that only looks is allowed this once: "always" can cover more than that tool.
      if (access === 'full' || goesAhead(tool, access)) {
        const allow = pick(access === 'full' ? ['allow_always', 'allow_once'] : ['allow_once'])
        if (allow) return { outcome: { outcome: 'selected', optionId: allow } }
      }
      const action =
        call.kind === 'execute' ? 'shell' : call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' ? 'edit' : 'other'
      const reply: RequestReply | null = await requests.ask({
        id: `permission-${str(call.toolCallId)}-${++counter}`,
        stepId: str(call.toolCallId) || undefined,
        kind: 'permission',
        action,
        summary: describeLunalTool(tool, inputOf(call) ?? inputs.get(callId)) ?? (str(call.title) || 'Use a tool'),
      })
      const decision = reply?.kind === 'permission' ? reply.decision : null
      const optionId =
        decision === 'allow'
          ? pick(['allow_once', 'allow_always'])
          : decision === 'allow-always'
            ? pick(['allow_always', 'allow_once'])
            : decision === 'deny'
              ? pick(['reject_once', 'reject_always'])
              : undefined
      return optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } }
    }

    const start = () => {
      const proc = spawnAgent(command, setup.cwd, { ...options.env, ...setup.env })
      const peer = new LineRpc(proc, {
        jsonrpcField: true,
        onNotification,
        onRequest,
        onExit: (_code, detail) => {
          rpc = null
          ready = null
          sessionId = null
          runId = null
          requests.drop()
          finish?.({ result: 'failed', error: `${command[0]} stopped${detail ? `: ${detail}` : '.'}` })
        },
      })
      rpc = peer
      return (async () => {
        const init = await peer.request<Json>('initialize', {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'lunal', title: 'Lunal', version: '1' },
        })
        const capabilities = (init.agentCapabilities ?? {}) as Json
        canLoad = capabilities.loadSession === true
        takesImages = ((capabilities.promptCapabilities ?? {}) as Json).image === true
        steers = (((init._meta ?? {}) as Json).steering as Json | undefined)?.supported === true
        authMethods = (Array.isArray(init.authMethods) ? init.authMethods : []) as { id: string; type?: string }[]
      })()
    }

    /** Some agents want to be told how they're signed in (an API key in the env, say) first. */
    const withAuth = async <T>(call: () => Promise<T>): Promise<T> => {
      try {
        return await call()
      } catch (error) {
        const authNeeded = error instanceof RpcError && (error.code === -32000 || /auth/i.test(error.message))
        if (!authNeeded || !authMethods.length) throw error
        // The sign-in the key is for (a Google login, say), else an API key in the env.
        const wanted = setup.env.LUNAL_ACP_AUTH_METHOD
        // A sign-in in a terminal (Kimi's) can't happen in the sandbox: its login has to come with the key.
        const usable = authMethods.filter((item) => item.type !== 'terminal')
        if (!usable.length) throw new Error('The agent isn’t signed in. Connect it again with a fresh login.')
        const method = usable.find((item) => item.id === wanted) ?? usable.find((item) => /key/i.test(item.id)) ?? usable[0]!
        await rpc!.request('authenticate', { methodId: method.id })
        return call()
      }
    }

    /** Opens a session with our tools, or without them for an agent that won't have it. */
    const withTools = async <T>(method: string, params: Json): Promise<T> => {
      const bridge = await tools.command()
      const open = (mcpServers: unknown[]) => withAuth(() => rpc!.request<T>(method, { ...params, mcpServers }))
      if (!bridge) return open([])
      const env = Object.entries(bridge.env).map(([name, value]) => ({ name, value }))
      try {
        return await open([{ name: SERVER, command: bridge.command, args: bridge.args, env }])
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        return open([])
      }
    }

    const openSession = async () => {
      const wanted = sessionId ?? setup.sessionId
      if (wanted && canLoad) {
        loading = true
        try {
          const loaded = await withTools<Json | null>('session/load', { sessionId: wanted, cwd: setup.cwd })
          sessionId = wanted
          readModes(loaded)
          readModels(loaded)
          return false
        } catch {
          // Gone (a new sandbox): a new session.
        } finally {
          loading = false
        }
      }
      // Its session didn't come back: the conversation goes with the next prompt instead.
      if (wanted && setup.history) lostHistory = setup.history
      const created = await withTools<Json>('session/new', { cwd: setup.cwd })
      sessionId = str(created.sessionId)
      readModes(created)
      readModels(created)
      return true
    }

    /** The models the agent offers, from the session it opened: its model list, or a "model" setting. Sent once. */
    let modelsSent = false
    let modelSetting: string | null = null
    const readModels = (response: Json | null) => {
      let models: AgentModel[] = []
      const listed = (response?.models ?? null) as Json | null
      if (Array.isArray(listed?.availableModels)) {
        models = (listed.availableModels as Json[]).map((model) => ({
          id: str(model.modelId),
          label: str(model.name) || str(model.modelId),
          description: str(model.description) || undefined,
        }))
      }
      const setting = (Array.isArray(response?.configOptions) ? (response.configOptions as Json[]) : []).find(
        (option) => option.category === 'model' && Array.isArray(option.options),
      )
      if (setting) {
        modelSetting = str(setting.id)
        if (!models.length) {
          const choices = (setting.options as Json[]).flatMap((choice) =>
            Array.isArray(choice.options) ? (choice.options as Json[]) : [choice],
          )
          models = choices.map((choice) => ({
            id: str(choice.value),
            label: str(choice.name) || str(choice.value),
            description: str(choice.description) || undefined,
          }))
        }
      }
      models = models.filter((model) => model.id)
      if (models.length && !modelsSent) {
        modelsSent = true
        emit({ type: 'models', models })
      }
    }

    /** Picks a model: by its "model" setting where the agent has one, else by session/set_model. */
    const setModel = async (model: string) => {
      if (modelSetting) await rpc!.request('session/set_config_option', { sessionId, configId: modelSetting, value: model }).catch(() => {})
      else await rpc!.request('session/set_model', { sessionId, modelId: model }).catch(() => {})
    }

    const readModes = (response: Json | null) => {
      const state = (response?.modes ?? null) as Json | null
      if (!state) return
      modes = (Array.isArray(state.availableModes) ? state.availableModes : []) as { id: string; name: string }[]
      currentMode = str(state.currentModeId) || currentMode
    }

    /** The agent's mode for this run's access level, if it has one that fits. */
    const applyAccess = async (level: AccessMode) => {
      const pinned = options.modes?.[level]
      const mode = pinned
        ? modes.find((item) => item.id === pinned)
        : modes.find((item) => MODE_HINTS[level].test(item.id) || MODE_HINTS[level].test(item.name))
      if (!mode || mode.id === currentMode) return
      await rpc!.request('session/set_mode', { sessionId, modeId: mode.id }).then(
        () => (currentMode = mode.id),
        () => {},
      )
    }

    /** A prompt's parts as ACP content blocks (pictures only for an agent that takes them). */
    const blocksOf = (parts: PromptPart[]) =>
      parts.flatMap((part): Json[] =>
        part.kind === 'text'
          ? [{ type: 'text', text: part.text }]
          : part.kind === 'file'
            ? [{ type: 'text', text: `@${part.path}` }]
            : takesImages
              ? [{ type: 'image', mimeType: part.mime, data: part.base64 }]
              : [],
      )

    const driver: Driver = {
      async run(request: RunRequest) {
        emit = request.emit
        access = request.access
        kinds = new Map()
        inputs = new Map()
        ours = new Set()
        streaming = null
        todoId = null
        stopping = false
        let session = sessionId
        try {
          if (!rpc || !ready) ready = start()
          await ready
          if (!sessionId || sessionId !== session) await openSession()
          if (sessionId !== session || !session) emit({ type: 'run.session', sessionId: sessionId! })
          session = sessionId
          await applyAccess(request.access)
          if (request.model) await setModel(request.model)
          // Stopped before there was a turn to stop.
          if (stopping) return { result: 'stopped' }
          const preamble: Json[] = lostHistory ? [{ type: 'text', text: historyPreamble(lostHistory) }] : []
          lostHistory = null
          const prompt = preamble.concat(blocksOf(request.parts))
          const stopped = new Promise<RunOutcome>((resolve) => {
            finish = resolve
          })
          const answer = rpc!.request<Json>('session/prompt', { sessionId, prompt }).then((result): RunOutcome => {
            const stopReason = str(result?.stopReason)
            if (stopReason === 'cancelled') return { result: 'stopped' }
            if (stopReason === 'refusal') return { result: 'failed', error: 'The agent refused.' }
            return { result: 'done' }
          })
          const outcome = await Promise.race([answer, stopped])
          endStreaming()
          return outcome
        } catch (error) {
          endStreaming()
          return { result: 'failed', error: reason(error) }
        } finally {
          finish = null
          requests.drop()
          // Steers the agent never asked for: the run's next turn.
          for (const item of midTurn.splice(0)) item.settle(false)
        }
      },
      async warm(request) {
        emit = request.emit
        access = request.access
        if (!rpc || !ready) ready = start()
        await ready
        if (sessionId) return
        await openSession()
        emit({ type: 'run.session', sessionId: sessionId! })
      },
      async steer(parts) {
        if (!rpc || !sessionId || !finish) return false
        // Qwen's way: it takes them at its next tool boundary, when it asks.
        if (!steers && drains) return new Promise<boolean>((settle) => midTurn.push({ blocks: blocksOf(parts), settle }))
        if (!steers && options.steer === 'kiro') {
          // Text only: a steer with a picture restarts the turn, picture and all.
          const text = promptText(parts)
          if (!text || parts.some((part) => part.kind === 'image')) return 'restart'
          try {
            // "queued" means this turn takes it, after the tool call or message it's in.
            return (await rpc.request<Json>('_session/steer', { sessionId, message: text }))?.queued === true
          } catch (error) {
            return unknownMethod(error) ? 'restart' : false
          }
        }
        if (!steers && options.steer === 'goose') {
          const prompt = blocksOf(parts)
          if (!prompt.length) return false
          // It names its turn just after it starts: before that, nothing to steer into.
          if (!runId) return 'restart'
          try {
            return !!str((await rpc.request<Json>('_goose/unstable/session/steer', { sessionId, prompt, expectedRunId: runId }))?.messageId)
          } catch (error) {
            return unknownMethod(error) ? 'restart' : false
          }
        }
        // No way to add to a turn: stop it, and the steer starts the next.
        if (!steers) return 'restart'
        try {
          // With "promptRequired", a steer that finds no turn running is left to us (the next turn) instead of starting one.
          const answer = await rpc.request<Json>('_session/steering', {
            sessionId,
            prompt: blocksOf(parts),
            _meta: { steering: { idleBehavior: 'promptRequired' } },
          })
          return answer?.outcome === 'injected' || answer?.outcome === 'startedNewTurn'
        } catch {
          return false
        }
      },
      stop() {
        stopping = true
        requests.drop()
        if (rpc && sessionId) rpc.notify('session/cancel', { sessionId })
        else finish?.({ result: 'stopped' })
      },
      reply(requestId, reply) {
        return requests.answer(requestId, reply)
      },
      close() {
        requests.drop()
        tools.close()
        rpc?.kill()
        rpc = null
      },
      async discover(report) {
        emit = report
        // A session and nothing sent: its models come back with it, its commands as an update, and there is no turn.
        if (!rpc || !ready) ready = start()
        await ready
        if (!sessionId) await openSession()
        if (commandsSeen) return
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, DISCOVER_WAIT_MS)
          commandsReady = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      },
    }
    return driver
  }
