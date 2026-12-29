import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AccessMode,
  AgentCommand,
  AgentLimits,
  AgentModel,
  FileChange,
  LimitWindow,
  PromptPart,
  RequestReply,
  StepBody,
  TodoItem,
} from '@lunal/shared'
import { VERSION } from '../config.ts'
import { promptText, reason, Requests, type Driver, type DriverFactory, type Emit, type RunOutcome, type RunRequest } from './driver.ts'
import { LineRpc, RpcError, spawnAgent } from './line-rpc.ts'
import { describeLunalTool, goesAhead, lunalStep, SERVER } from './lunal-tools.ts'
import { ToolBridge } from './tool-bridge.ts'

/*
 * Codex, through its own server: `codex app-server`, JSON-RPC over stdio.
 * A conversation is one Codex thread; each run is a turn on it. Items Codex
 * reports (messages, reasoning, commands, patches, tool calls) become steps.
 */

type Json = Record<string, unknown>
const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** A limit window by its length: Codex's are 5 hours and a week, on ChatGPT plans. */
const windowOf = (raw: unknown, fallback: string): LimitWindow | null => {
  const window = raw as Json | null
  if (!window || typeof window.usedPercent !== 'number') return null
  const minutes = Number(window.windowDurationMins) || 0
  const [id, label] =
    minutes === 300
      ? ['five_hour', '5-hour']
      : minutes === 10_080
        ? ['weekly', 'Weekly']
        : minutes === 43_200
          ? ['monthly', 'Monthly']
          : minutes
            ? [`${minutes}m`, minutes % 1440 === 0 ? `${minutes / 1440}-day` : `${Math.round(minutes / 60)}-hour`]
            : [fallback, fallback === 'primary' ? 'Short-term' : 'Long-term']
  return {
    id,
    label,
    usedPercent: Math.min(100, window.usedPercent),
    resetsAt: typeof window.resetsAt === 'number' ? window.resetsAt * 1000 : undefined,
  }
}

/** The account's limits from a Codex rate-limit snapshot (ChatGPT sign-ins; API keys have none). */
const limitsOf = (raw: unknown): AgentLimits | null => {
  const snapshot = raw as Json | null
  if (!snapshot) return null
  const windows = [windowOf(snapshot.primary, 'primary'), windowOf(snapshot.secondary, 'secondary')].filter(
    (window): window is LimitWindow => window !== null,
  )
  const credits = snapshot.credits as Json | null
  const balance = credits?.unlimited
    ? 'Unlimited credits'
    : credits?.hasCredits && str(credits.balance)
      ? `${str(credits.balance)} credits left`
      : undefined
  if (!windows.length && !balance) return null
  const plan = str(snapshot.planType)
  return {
    plan: plan && plan !== 'unknown' ? plan : undefined,
    windows,
    credits: balance,
    blocked: Boolean(snapshot.rateLimitReachedType),
    at: Date.now(),
  }
}

/** Our access modes in Codex's terms. */
const POLICY: Record<AccessMode, { approvalPolicy: string; sandbox: string; sandboxPolicy: Json }> = {
  full: { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } },
  confirm: { approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite' } },
  plan: { approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' } },
}

const CHANGE_OP: Record<string, FileChange['op']> = { add: 'create', delete: 'delete', update: 'modify' }

const fileChanges = (changes: unknown): FileChange[] =>
  (Array.isArray(changes) ? changes : []).map((change: Json) => {
    const kind = (change.kind ?? {}) as Json
    const movedTo = str(kind.move_path)
    return movedTo
      ? { path: movedTo, op: 'move', from: str(change.path), diff: str(change.diff) || undefined }
      : { path: str(change.path), op: CHANGE_OP[str(kind.type)] ?? 'modify', diff: str(change.diff) || undefined }
  })

/** MCP results as text: their text parts. */
const mcpText = (result: unknown) =>
  ((result as Json | null)?.content as Json[] | undefined)
    ?.map((part) => (part.type === 'text' ? str(part.text) : ''))
    .filter(Boolean)
    .join('\n') ?? ''

/** What a Codex item looks like as a step, or null for items that aren't one. */
const stepOf = (item: Json): StepBody | null => {
  switch (item.type) {
    case 'agentMessage':
    case 'plan':
      return { kind: 'reply', text: str(item.text) }
    case 'reasoning': {
      const summary = Array.isArray(item.summary) ? item.summary.join('\n\n') : ''
      return { kind: 'thought', text: summary }
    }
    case 'commandExecution':
      return { kind: 'shell', command: str(item.command), cwd: str(item.cwd) || undefined, output: str(item.aggregatedOutput) }
    case 'fileChange':
      return { kind: 'edit', changes: fileChanges(item.changes) }
    case 'mcpToolCall':
      return (
        (item.server === SERVER ? lunalStep(str(item.tool), item.arguments) : null) ?? {
          kind: 'tool',
          name: str(item.tool),
          source: str(item.server) || undefined,
          input: item.arguments,
          output: '',
        }
      )
    case 'dynamicToolCall':
      return { kind: 'tool', name: str(item.tool), source: str(item.namespace) || undefined, input: item.arguments, output: '' }
    case 'webSearch': {
      const action = (item.action ?? {}) as Json
      if (action.type === 'openPage' && str(action.url)) return { kind: 'fetch', url: str(action.url) }
      return { kind: 'find', scope: 'web', query: str(item.query) }
    }
    case 'collabAgentToolCall':
      return { kind: 'delegate', task: str(item.prompt), helper: str(item.model) || undefined, output: '' }
    case 'imageView':
      return { kind: 'read', paths: [str(item.path)] }
    default:
      return null
  }
}

/** The finished item's final details, as an update to its step. */
const finalOf = (item: Json, step: StepBody): Partial<StepBody> & { kind: StepBody['kind'] } => {
  switch (step.kind) {
    case 'reply':
      return { kind: 'reply', text: str(item.text) || undefined }
    case 'thought': {
      const summary = Array.isArray(item.summary) ? item.summary.join('\n\n') : ''
      return summary ? { kind: 'thought', text: summary } : { kind: 'thought' }
    }
    case 'shell':
      return { kind: 'shell', exitCode: typeof item.exitCode === 'number' ? item.exitCode : undefined }
    case 'edit':
      return { kind: 'edit', changes: fileChanges(item.changes) }
    case 'tool': {
      const output = item.type === 'mcpToolCall' ? mcpText(item.result) || str((item.error as Json | null)?.message) : ''
      return output ? { kind: 'tool', output } : { kind: 'tool' }
    }
    default:
      return { kind: step.kind }
  }
}

const stateOf = (status: unknown) => (status === 'declined' ? 'refused' : status === 'failed' ? 'failed' : ('ok' as const))

export const codexDriver: DriverFactory = (setup) => {
  let rpc: LineRpc | null = null
  let threadId = setup.sessionId ?? null
  let ready: Promise<void> | null = null

  // The current run.
  let emit: Emit = () => {}
  let access: AccessMode = 'full'
  let turnId: string | null = null
  /** Steers sent so far, to name their images. */
  let steers = 0
  /** MCP tools asked about so far, to name the requests. */
  let asks = 0
  let finish: ((outcome: RunOutcome) => void) | null = null
  let stopping = false
  let steps = new Map<string, StepBody>()
  let todoOpen = false
  const requests = new Requests(() => emit)
  const tools = new ToolBridge(() => access)

  const onNotification = (method: string, raw: unknown) => {
    const params = (raw ?? {}) as Json
    if (params.threadId && params.threadId !== threadId) return
    switch (method) {
      case 'turn/started':
        turnId = str((params.turn as Json)?.id) || turnId
        return
      case 'account/rateLimits/updated': {
        const limits = limitsOf(params.rateLimits)
        if (limits) emit({ type: 'limits', limits })
        return
      }
      case 'item/started': {
        const item = params.item as Json
        const step = stepOf(item)
        if (!step || steps.has(str(item.id))) return
        steps.set(str(item.id), step)
        emit({ type: 'step.open', stepId: str(item.id), body: step })
        return
      }
      case 'item/agentMessage/delta':
      case 'item/reasoning/summaryTextDelta':
        if (steps.has(str(params.itemId)))
          emit({ type: 'step.stream', stepId: str(params.itemId), field: 'text', chunk: str(params.delta) })
        return
      case 'item/commandExecution/outputDelta':
        if (steps.has(str(params.itemId)))
          emit({ type: 'step.stream', stepId: str(params.itemId), field: 'output', chunk: str(params.delta) })
        return
      case 'item/completed': {
        const item = params.item as Json
        const id = str(item.id)
        let step = steps.get(id)
        if (!step) {
          // Some items only ever arrive finished.
          const opened = stepOf(item)
          if (!opened) {
            if (item.type === 'contextCompaction')
              emit({ type: 'notice', level: 'info', text: 'Compacted the conversation to free up context.' })
            return
          }
          step = opened
          steps.set(id, step)
          emit({ type: 'step.open', stepId: id, body: step })
        }
        emit({ type: 'step.update', stepId: id, body: finalOf(item, step) })
        emit({ type: 'step.close', stepId: id, state: stateOf(item.status) })
        return
      }
      case 'turn/plan/updated': {
        const items: TodoItem[] = (Array.isArray(params.plan) ? params.plan : []).map((entry: Json) => ({
          text: str(entry.step),
          state: entry.status === 'completed' ? 'done' : entry.status === 'inProgress' ? 'active' : 'pending',
        }))
        const stepId = `todo-${str(params.turnId)}`
        if (!todoOpen) {
          todoOpen = true
          emit({ type: 'step.open', stepId, body: { kind: 'todo', items } })
        } else emit({ type: 'step.update', stepId, body: { kind: 'todo', items } })
        return
      }
      case 'thread/tokenUsage/updated': {
        const usage = (params.tokenUsage ?? {}) as Json
        const total = (usage.total ?? {}) as Json
        const last = (usage.last ?? {}) as Json
        emit({
          type: 'usage',
          usage: {
            inputTokens: Number(total.inputTokens) || 0,
            outputTokens: Number(total.outputTokens) || 0,
            cachedTokens: Number(total.cachedInputTokens) || undefined,
            contextTokens: Number(last.totalTokens) || undefined,
            contextLimit: typeof usage.modelContextWindow === 'number' ? usage.modelContextWindow : undefined,
          },
        })
        return
      }
      case 'error': {
        const error = (params.error ?? {}) as Json
        emit({ type: 'notice', level: params.willRetry ? 'warning' : 'error', text: str(error.message) || 'Codex reported an error.' })
        return
      }
      case 'turn/completed': {
        const turn = (params.turn ?? {}) as Json
        if (turnId && turn.id !== turnId) return
        if (todoOpen) emit({ type: 'step.close', stepId: `todo-${str(turn.id)}`, state: 'ok' })
        const status = turn.status
        const message = str((turn.error as Json | null)?.message)
        finish?.(
          status === 'completed'
            ? { result: 'done' }
            : status === 'interrupted'
              ? { result: 'stopped' }
              : { result: 'failed', error: message || 'Codex couldn’t finish.' },
        )
        return
      }
    }
  }

  /** Codex asking: approvals and questions become requests for the user. */
  const onRequest = async (method: string, raw: unknown): Promise<unknown> => {
    const params = (raw ?? {}) as Json
    const id = `${method}:${str(params.itemId)}:${str(params.approvalId) || Date.now()}`
    const decision = (reply: RequestReply | null) =>
      reply?.kind === 'permission'
        ? reply.decision === 'allow'
          ? 'accept'
          : reply.decision === 'allow-always'
            ? 'acceptForSession'
            : 'decline'
        : 'cancel'

    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const reply = await requests.ask({
          id,
          stepId: str(params.itemId) || undefined,
          kind: 'permission',
          action: 'shell',
          summary: str(params.command) || 'Run a command',
          detail: str(params.reason) || undefined,
        })
        return { decision: decision(reply) }
      }
      case 'item/fileChange/requestApproval': {
        const reply = await requests.ask({
          id,
          stepId: str(params.itemId) || undefined,
          kind: 'permission',
          action: 'edit',
          summary: str(params.reason) || 'Change files',
        })
        return { decision: decision(reply) }
      }
      case 'item/tool/requestUserInput': {
        // One request per question, in order.
        const answers: Record<string, { answers: string[] }> = {}
        for (const question of (Array.isArray(params.questions) ? params.questions : []) as Json[]) {
          const options = Array.isArray(question.options) ? (question.options as Json[]) : []
          const text = [str(question.header), str(question.question)].filter(Boolean).join(': ')
          const reply = await requests.ask(
            options.length
              ? {
                  id: `${id}:${str(question.id)}`,
                  kind: 'choice',
                  question: text,
                  multiple: false,
                  options: options.map((option) => ({
                    id: str(option.label),
                    label: str(option.label),
                    hint: str(option.description) || undefined,
                  })),
                }
              : { id: `${id}:${str(question.id)}`, kind: 'text', question: text },
          )
          if (!reply) throw new RpcError(-32000, 'The user stopped the run.')
          answers[str(question.id)] = { answers: reply.kind === 'choice' ? reply.chosen : reply.kind === 'text' ? [reply.text] : [] }
        }
        return { answers }
      }
      case 'mcpServer/elicitation/request': {
        // How Codex asks before an MCP tool that does something. Anything else a server asks for isn't offered.
        const meta = (params._meta ?? {}) as Json
        if (meta.codex_approval_kind !== 'mcp_tool_call') return { action: 'decline', content: null, _meta: null }
        // Its message is all that names the tool: Allow the <server> MCP server to run tool "<tool>"?
        const tool = /tool "([^"]+)"/.exec(str(params.message))?.[1] ?? ''
        const ours = params.serverName === SERVER
        if (ours && goesAhead(tool, access)) return { action: 'accept', content: null, _meta: null }
        const reply = await requests.ask({
          id: `${id}:${++asks}`,
          kind: 'permission',
          action: 'tool',
          summary: (ours && describeLunalTool(tool, meta.tool_params)) || str(params.message) || 'Use a tool',
        })
        if (reply?.kind !== 'permission') return { action: 'cancel', content: null, _meta: null }
        if (reply.decision === 'deny') return { action: 'decline', content: null, _meta: null }
        return { action: 'accept', content: null, _meta: reply.decision === 'allow-always' ? { persist: 'session' } : null }
      }
      default:
        throw new RpcError(-32601, `Lunal doesn’t handle ${method}.`)
    }
  }

  const start = () => {
    const proc = spawnAgent(['codex', 'app-server'], setup.cwd, setup.env)
    let peer: LineRpc
    peer = new LineRpc(proc, {
      jsonrpcField: false,
      onNotification,
      onRequest,
      onExit: (_code, detail) => {
        // Only the process that's still current: an old one going doesn't disturb its replacement.
        if (rpc !== peer) return
        rpc = null
        ready = null
        requests.drop()
        finish?.({ result: 'failed', error: `Codex stopped${detail ? `: ${detail}` : '.'}` })
      },
    })
    rpc = peer
    return (async () => {
      await peer.request('initialize', {
        clientInfo: { name: 'lunal', title: 'Lunal', version: VERSION },
        capabilities: { experimentalApi: false, requestAttestation: false },
      })
      peer.notify('initialized')
      // Signs in with the user's key, when given one (otherwise Codex's own login, if any).
      const apiKey = setup.env.OPENAI_API_KEY
      if (apiKey) await peer.request('account/login/start', { type: 'apiKey', apiKey })
    })()
  }

  /** Starts the server, clearing a failed start (and its child) so the next run retries. */
  const ensureReady = () => {
    if (rpc && ready) return ready
    const starting = start()
    ready = starting
    void starting.catch(() => {
      // Only this start's failure: a newer one may have replaced it.
      if (ready !== starting) return
      ready = null
      rpc?.kill()
      rpc = null
    })
    return starting
  }

  /** After a run, the account's limits, where Codex has them (a ChatGPT sign-in). */
  const readLimits = async () => {
    const answer = (await Promise.race([
      rpc?.request('account/rateLimits/read').catch(() => null),
      Bun.sleep(5_000).then(() => null),
    ])) as Json | null
    const limits = limitsOf(answer?.rateLimits)
    if (limits) emit({ type: 'limits', limits })
  }

  /** Once per conversation: the models this account can use (Codex's /model list). */
  let modelsRead = false
  const readModels = async () => {
    if (modelsRead || !rpc) return
    modelsRead = true
    const models: AgentModel[] = []
    let cursor: string | null = null
    for (let page = 0; page < 10; page++) {
      const answer = (await Promise.race([
        rpc.request('model/list', { cursor, limit: 100 }).catch(() => null),
        Bun.sleep(5_000).then(() => null),
      ])) as { data?: Json[]; nextCursor?: string | null } | null
      if (!answer?.data) break
      for (const model of answer.data) {
        const id = str(model.model) || str(model.id)
        if (id && model.hidden !== true) {
          const efforts = Array.isArray(model.supportedReasoningEfforts)
            ? (model.supportedReasoningEfforts as Json[]).map((option) => str(option.reasoningEffort)).filter(Boolean)
            : undefined
          models.push({
            id,
            label: str(model.displayName) || id,
            description: str(model.description) || undefined,
            efforts,
            defaultEffort: str(model.defaultReasoningEffort) || undefined,
          })
        }
      }
      cursor = answer.nextCursor ?? null
      if (!cursor) break
    }
    if (models.length) emit({ type: 'models', models })
  }

  /** The thread this conversation uses: the one to continue, or a new one. */
  const thread = async (request: RunRequest) => {
    const policy = POLICY[request.access]
    const bridge = await tools.command()
    const config = bridge ? { [`mcp_servers.${SERVER}`]: { ...bridge, tool_timeout_sec: 120 } } : undefined
    if (threadId) {
      try {
        await rpc!.request('thread/resume', {
          threadId,
          cwd: setup.cwd,
          approvalPolicy: policy.approvalPolicy,
          sandbox: policy.sandbox,
          config,
        })
        return
      } catch {
        // Gone (a new sandbox): start over.
        threadId = null
      }
    }
    const started = await rpc!.request<{ thread: { id: string } }>('thread/start', {
      cwd: setup.cwd,
      model: request.model,
      approvalPolicy: policy.approvalPolicy,
      sandbox: policy.sandbox,
      config,
    })
    threadId = started.thread.id
  }

  /** Codex's skills, shown as slash commands: listed once per conversation; "/name arguments" runs the skill. */
  const skills = new Map<string, string>()
  let skillsRead = false
  const readSkills = async () => {
    if (skillsRead || !rpc) return
    skillsRead = true
    const answer = (await Promise.race([
      rpc.request('skills/list', { cwds: [setup.cwd] }).catch(() => null),
      Bun.sleep(5_000).then(() => null),
    ])) as { data?: { skills?: Json[] }[] } | null
    const commands: AgentCommand[] = []
    for (const entry of answer?.data ?? []) {
      for (const skill of entry.skills ?? []) {
        const name = str(skill.name)
        if (!name || skill.enabled === false || skills.has(name)) continue
        skills.set(name, str(skill.path))
        commands.push({ name, description: str(skill.shortDescription) || str(skill.description) || undefined })
      }
    }
    if (commands.length) emit({ type: 'commands', commands })
  }

  /** The prompt's text, or a skill and its arguments when it starts with "/skill". */
  const textInputs = async (parts: PromptPart[]): Promise<Json[]> => {
    await readSkills()
    const text = promptText(parts)
    const invoked = /^\s*\/(\S+)\s*([\s\S]*)$/.exec(text)
    if (invoked && skills.has(invoked[1]!)) {
      return [
        { type: 'skill', name: invoked[1]!, path: skills.get(invoked[1]!)! },
        ...(invoked[2]!.trim() ? [{ type: 'text', text: invoked[2]!, text_elements: [] }] : []),
      ]
    }
    return [{ type: 'text', text, text_elements: [] }]
  }

  /** Images go to files Codex can read, named after the run (and the steer). */
  const imageInputs = async (parts: PromptPart[], name: string) => {
    const images = parts.filter((part) => part.kind === 'image')
    if (!images.length) return []
    const folder = join(tmpdir(), 'lunal-images')
    await mkdir(folder, { recursive: true })
    return Promise.all(
      images.map(async (image, index) => {
        const path = join(folder, `${name}-${index}.${image.mime.split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'png'}`)
        await writeFile(path, Buffer.from(image.base64, 'base64'))
        return { type: 'localImage', path }
      }),
    )
  }

  const driver: Driver = {
    async run(request) {
      emit = request.emit
      access = request.access
      steps = new Map()
      todoOpen = false
      turnId = null
      stopping = false
      const outcome = new Promise<RunOutcome>((resolve) => {
        finish = (value) => {
          finish = null
          resolve(value)
        }
      })
      try {
        // A stop during startup settles the run without waiting for the server to come up.
        await Promise.race([ensureReady(), outcome])
        // Stopped while it was starting: the prompt never goes.
        if (stopping) {
          const result = await outcome
          requests.drop()
          return result
        }
        const firstThread = !threadId
        await thread(request)
        if (firstThread || threadId !== setup.sessionId) emit({ type: 'run.session', sessionId: threadId! })
        const policy = POLICY[request.access]
        const started = await rpc!.request<{ turn: { id: string } }>('turn/start', {
          threadId,
          input: [...(await textInputs(request.parts)), ...(await imageInputs(request.parts, request.runId))],
          model: request.model,
          effort: request.effort,
          approvalPolicy: policy.approvalPolicy,
          sandboxPolicy: policy.sandboxPolicy,
        })
        turnId = started.turn.id
      } catch (error) {
        finish?.({ result: 'failed', error: reason(error) })
      }
      const result = await outcome
      requests.drop()
      await Promise.all([readLimits(), readModels()])
      return result
    },
    async steer(parts) {
      if (!rpc || !threadId || !turnId || !finish) return false
      const expectedTurnId = turnId
      try {
        const input = [...(await textInputs(parts)), ...(await imageInputs(parts, `${expectedTurnId}-${++steers}`))]
        // Refused when that turn is no longer the one running: it goes as the next turn then.
        await rpc.request('turn/steer', { threadId, expectedTurnId, input })
        return true
      } catch {
        return false
      }
    },
    stop() {
      stopping = true
      requests.drop()
      if (rpc && threadId && turnId) void rpc.request('turn/interrupt', { threadId, turnId }).catch(() => {})
      else finish?.({ result: 'stopped' })
    },
    reply(requestId, reply) {
      requests.answer(requestId, reply)
    },
    close() {
      requests.drop()
      tools.close()
      rpc?.kill()
      rpc = null
      // A run in flight is abandoned: settle it so its turn ends and its timers go.
      finish?.({ result: 'stopped' })
    },
  }
  return driver
}
