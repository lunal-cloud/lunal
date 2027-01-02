import {
  CopilotClient,
  RuntimeConnection,
  type CopilotSession,
  type PermissionRequest,
  type PermissionRequestResult,
} from '@microsoft/copilot-sdk'
import type { AccessMode, AgentCommand, AgentLimits, AgentModel, RequestReply, StepBody, StepKind, TodoItem } from '@lunal/shared'
import {
  afterwards,
  DISCOVER_WAIT_MS,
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
import { describeLunalTool, goesAhead, lunalStep, SERVER } from './lunal-tools.ts'
import { ToolBridge } from './tool-bridge.ts'
import { findCommand } from '../windows.ts'

/*
 * GitHub Copilot through its SDK, on the `copilot` CLI installed in the
 * sandbox (spawned over stdio, not the SDK's in-process runtime). A session
 * per chat, a message per run; its events stream the reply, the tools it
 * runs and their results, and it asks permission and questions through
 * handlers.
 */

type Json = Record<string, unknown>
const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** Its own bookkeeping, not work to show. */
const HIDDEN_TOOLS = new Set(['report_intent'])

const todos = (raw: unknown): TodoItem[] =>
  (Array.isArray(raw) ? (raw as Json[]) : []).map((todo) => ({
    text: str(todo.content) || str(todo.title) || str(todo.text),
    state: todo.status === 'completed' || todo.status === 'done' ? 'done' : todo.status === 'in_progress' ? 'active' : 'pending',
  }))

/** A tool call as a step, from the tool's name and arguments. */
const stepOf = (name: string, input: Json): StepBody => {
  const path = str(input.path) || str(input.file_path) || str(input.filePath)
  switch (name) {
    case 'bash':
    case 'shell':
    case 'powershell':
      return { kind: 'shell', command: str(input.command), output: '' }
    case 'view':
    case 'read':
    case 'read_file':
      return { kind: 'read', paths: [path] }
    case 'create':
      return { kind: 'edit', changes: [{ path, op: 'create' }] }
    case 'edit':
    case 'str_replace':
    case 'str_replace_editor':
    case 'apply_patch':
      return { kind: 'edit', changes: path ? [{ path, op: 'modify' }] : [] }
    case 'grep':
    case 'rg':
      return { kind: 'find', scope: 'code', query: str(input.pattern) || str(input.query) }
    case 'glob':
      return { kind: 'find', scope: 'files', query: str(input.pattern) }
    case 'web_fetch':
    case 'fetch':
      return { kind: 'fetch', url: str(input.url) }
    case 'web_search':
      return { kind: 'find', scope: 'web', query: str(input.query) }
    case 'update_todo':
    case 'todo_write':
      return { kind: 'todo', items: todos(input.todos ?? input.items) }
    case 'task':
      return { kind: 'delegate', task: str(input.description) || str(input.prompt), helper: str(input.agent_type) || undefined, output: '' }
    default:
      return lunalStep(name, input) ?? { kind: 'tool', name, input, output: '' }
  }
}

/** A Copilot plan's allowances (premium requests, chat), from its quota. */
const limitsOf = (raw: unknown): AgentLimits | null => {
  const snapshots = ((raw as { quotaSnapshots?: Record<string, Json | undefined> } | null)?.quotaSnapshots ?? {}) as Record<
    string,
    Json | undefined
  >
  const windows = []
  for (const [key, snapshot] of Object.entries(snapshots)) {
    if (!snapshot || snapshot.isUnlimitedEntitlement === true || typeof snapshot.remainingPercentage !== 'number') continue
    const label =
      key === 'premium_interactions' ? 'Premium requests' : key.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase())
    const resetsAt = typeof snapshot.resetDate === 'string' ? Date.parse(snapshot.resetDate) : NaN
    windows.push({
      id: key === 'premium_interactions' ? 'premium' : key,
      label,
      usedPercent: Math.max(0, Math.min(100, 100 - snapshot.remainingPercentage)),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined,
    })
  }
  return windows.length ? { windows, at: Date.now() } : null
}

export const copilotDriver: DriverFactory = (setup) => {
  let client: CopilotClient | null = null
  /** Copilot's slash commands (its own, skills, plugins): listed once per conversation, run by name. */
  const commandNames = new Set<string>()
  let commandsRead = false
  const readCommands = async (waitMs = 5_000) => {
    if (commandsRead || !session) return
    commandsRead = true
    const answer = (await Promise.race([session.rpc.commands.list().catch(() => null), Bun.sleep(waitMs).then(() => null)])) as {
      commands?: { name: string; description?: string }[]
    } | null
    const commands: AgentCommand[] = (answer?.commands ?? [])
      .filter((command) => command.name)
      .map((command) => ({ name: command.name.replace(/^\//, ''), description: command.description || undefined }))
    for (const command of commands) commandNames.add(command.name)
    if (commands.length) emit({ type: 'commands', commands })
  }
  /** Once per conversation: the models this Copilot plan offers. */
  let modelsRead = false
  const readModels = async (waitMs = 5_000) => {
    if (modelsRead || !client) return
    modelsRead = true
    const listed = await Promise.race([client.listModels().catch(() => null), Bun.sleep(waitMs).then(() => null)])
    const models: AgentModel[] = (listed ?? []).map((model) => ({
      id: model.id,
      label: model.name || model.id,
      efforts: model.supportedReasoningEfforts ?? [],
      defaultEffort: model.defaultReasoningEffort,
    }))
    if (models.length) emit({ type: 'models', models })
  }
  /** After a run, what's left of the plan. */
  const readLimits = async () => {
    const quota = await Promise.race([client?.rpc.account.getQuota({}).catch(() => null), Bun.sleep(5_000).then(() => null)])
    const limits = limitsOf(quota)
    if (limits) emit({ type: 'limits', limits })
  }
  let session: CopilotSession | null = null
  let unsubscribe: (() => void) | null = null
  let sessionId = setup.sessionId ?? null
  let model: string | null = null
  const stderr = new StderrTail()
  let requestSeq = 0

  // The current run.
  let emit: Emit = () => {}
  let access: AccessMode = 'full'
  let finish: ((outcome: RunOutcome) => void) | null = null
  let stopping = false
  let steps = new Map<string, StepKind>()
  let closed = new Set<string>()
  let spent = { input: 0, output: 0, cached: 0, cost: 0 }
  const requests = new Requests(() => emit)
  const tools = new ToolBridge(() => access)

  const closeStep = (id: string, state: 'ok' | 'failed' | 'refused', error?: string) => {
    if (closed.has(id) || !steps.has(id)) return
    closed.add(id)
    emit({ type: 'step.close', stepId: id, state, error })
  }

  /** A reply or thought, streamed in pieces and then given whole. */
  const writing = (id: string, kind: 'reply' | 'thought', chunk: string) => {
    if (!chunk) return
    if (!steps.has(id)) {
      steps.set(id, kind)
      emit({ type: 'step.open', stepId: id, body: { kind, text: chunk } })
    } else emit({ type: 'step.stream', stepId: id, field: 'text', chunk })
  }
  const written = (id: string, kind: 'reply' | 'thought', text: string) => {
    if (!steps.has(id)) {
      if (!text) return
      steps.set(id, kind)
      emit({ type: 'step.open', stepId: id, body: { kind, text } })
    }
    closeStep(id, 'ok')
  }

  const onEvent = (event: { type: string; data: unknown }) => {
    const data = (event.data ?? {}) as Json
    // A helper agent's own work stays inside its task step.
    if (data.parentToolCallId) return
    switch (event.type) {
      case 'assistant.message_delta':
        return writing(`reply:${str(data.messageId)}`, 'reply', str(data.deltaContent))
      case 'assistant.reasoning_delta':
        return writing(`thought:${str(data.reasoningId)}`, 'thought', str(data.deltaContent))
      case 'assistant.message':
        return written(`reply:${str(data.messageId)}`, 'reply', str(data.content))
      case 'assistant.reasoning':
        return written(`thought:${str(data.reasoningId)}`, 'thought', str(data.content))
      case 'tool.execution_start': {
        const name = str(data.toolName)
        const id = str(data.toolCallId)
        if (HIDDEN_TOOLS.has(name) || steps.has(id)) return
        const body = stepOf(name, (data.arguments ?? {}) as Json)
        steps.set(id, body.kind)
        emit({ type: 'step.open', stepId: id, body })
        return
      }
      case 'tool.execution_complete': {
        const id = str(data.toolCallId)
        const kind = steps.get(id)
        if (!kind) return
        const result = (data.result ?? {}) as Json
        const output = str(result.detailedContent) || str(result.content)
        if (output && (kind === 'shell' || kind === 'tool' || kind === 'delegate'))
          emit({ type: 'step.update', stepId: id, body: { kind, output } })
        if (data.success === true) return closeStep(id, 'ok')
        const error = str((data.error as Json | undefined)?.message)
        closeStep(id, /reject|denied|declined|permission/i.test(error) ? 'refused' : 'failed', error.slice(0, 500))
        return
      }
      case 'assistant.usage': {
        spent = {
          input: spent.input + (Number(data.inputTokens) || 0),
          output: spent.output + (Number(data.outputTokens) || 0),
          cached: spent.cached + (Number(data.cacheReadTokens) || 0),
          cost: spent.cost + (Number(data.cost) || 0),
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
      case 'session.idle':
        return finish?.(stopping ? { result: 'stopped' } : { result: 'done' })
      case 'session.error':
        if (stopping) return finish?.({ result: 'stopped' })
        return finish?.({ result: 'failed', error: str(data.message) || 'Copilot failed.' })
    }
  }

  /** Copilot asking whether a tool may run. */
  const onPermission = async (request: PermissionRequest): Promise<PermissionRequestResult> => {
    const asked = request as unknown as Json
    const kind = str(asked.kind)
    const reads = kind === 'read'
    const ours = kind === 'mcp' && asked.serverName === SERVER ? str(asked.toolName) : ''
    if (access === 'full' || reads || goesAhead(ours, access)) return { kind: 'approve-once' }
    if (access === 'plan') return { kind: 'reject', feedback: 'Plan mode: look and plan, but don’t change anything or run commands.' }
    const reply: RequestReply | null = await requests.ask({
      id: `permission-${++requestSeq}`,
      stepId: str(asked.toolCallId) || undefined,
      kind: 'permission',
      action: kind === 'shell' ? 'shell' : kind === 'write' ? 'edit' : 'tool',
      summary:
        describeLunalTool(ours, asked.args) ||
        str(asked.fullCommandText) ||
        str(asked.fileName) ||
        str(asked.url) ||
        str(asked.toolName) ||
        kind,
      detail: str(asked.intention) || undefined,
    })
    if (reply?.kind === 'permission' && reply.decision === 'allow') return { kind: 'approve-once' }
    if (reply?.kind === 'permission' && reply.decision === 'allow-always') return { kind: 'approve-for-session' }
    return { kind: 'reject', feedback: 'The user said no.' }
  }

  /** Copilot asking the user a question. */
  const onUserInput = async (request: { question: string; choices?: string[]; allowFreeform?: boolean }) => {
    const choices = request.choices ?? []
    const reply = await requests.ask(
      choices.length
        ? {
            id: `question-${++requestSeq}`,
            kind: 'choice',
            question: request.question,
            multiple: false,
            options: choices.map((choice) => ({ id: choice, label: choice })),
          }
        : { id: `question-${++requestSeq}`, kind: 'text', question: request.question },
    )
    if (reply?.kind === 'choice') return { answer: reply.chosen.join(', '), wasFreeform: false }
    if (reply?.kind === 'text') return { answer: reply.text, wasFreeform: true }
    return { answer: '', wasFreeform: true }
  }

  /** Starts the CLI and opens (or picks up) the chat's session. */
  const open = async (request: Pick<RunRequest, 'model' | 'effort'>) => {
    const executable = findCommand('copilot', setup.env.PATH)
    if (!executable) throw new Error('Copilot isn’t installed in the sandbox.')
    const token = setup.env.COPILOT_GITHUB_TOKEN || setup.env.GH_TOKEN || setup.env.GITHUB_TOKEN
    client = new CopilotClient({
      mode: 'coding-agent',
      runtime: RuntimeConnection.forSpawnedStdio({ path: executable, env: { ...process.env, ...setup.env }, workingDirectory: setup.cwd }),
      ...(token ? { github: { token } } : {}),
    })
    await client.start()
    const bridge = await tools.command()
    const config = {
      workingDirectory: setup.cwd,
      events: { streaming: true },
      permissions: { onRequest: onPermission },
      interaction: { onUserInputRequest: onUserInput },
      ...(bridge
        ? { mcpServers: { [SERVER]: { type: 'stdio' as const, ...bridge, tools: ['*'], timeout: 120_000, deferTools: 'never' as const } } }
        : {}),
      ...(request.model ? { model: request.model } : {}),
      ...(request.effort ? { inference: { reasoningEffort: request.effort as 'low' | 'medium' | 'high' } } : {}),
    }
    session = sessionId
      ? await client.resumeSession(sessionId, config).catch(() => client!.createSession(config))
      : await client.createSession(config)
    model = request.model ?? null
    unsubscribe = session.on((event) => onEvent(event as unknown as { type: string; data: unknown }))
    if (session.sessionId !== sessionId) {
      sessionId = session.sessionId
      emit({ type: 'run.session', sessionId })
    }
  }

  const end = () => {
    unsubscribe?.()
    unsubscribe = null
    const [openSession, openClient] = [session, client]
    session = null
    client = null
    void openSession?.disconnect().catch(() => {})
    void openClient?.stop().catch(() => {})
  }

  const driver: Driver = {
    async run(request) {
      emit = request.emit
      access = request.access
      stopping = false
      steps = new Map()
      closed = new Set()
      spent = { input: 0, output: 0, cached: 0, cost: 0 }
      const outcome = new Promise<RunOutcome>((resolve) => {
        finish = (value) => {
          finish = null
          resolve(value)
        }
      })
      try {
        if (!session) await open(request)
        else if (request.model && request.model !== model) {
          await session.setModel(request.model)
          model = request.model
        }
        const files = request.parts.flatMap((part) => (part.kind === 'file' ? [{ type: 'file' as const, path: part.path }] : []))
        await readCommands()
        // "/name arguments" for one of Copilot's commands runs it: some answer at once, some become a prompt.
        const text = promptText(request.parts.filter((part) => part.kind === 'text')).trim()
        const invoked = /^\/(\S+)\s*([\s\S]*)$/.exec(text)
        // Stopped before there was a turn to stop.
        if (stopping) finish?.({ result: 'stopped' })
        else if (invoked && commandNames.has(invoked[1]!)) {
          const result = (await session!.rpc.commands.invoke({ name: invoked[1]!, input: invoked[2] || undefined })) as {
            kind: string
            text?: string
            message?: string
            prompt?: string
          }
          if (result.kind === 'agent-prompt' && result.prompt) {
            await session!.send({ prompt: result.prompt, ...(files.length ? { attachments: files } : {}) })
          } else {
            const reply =
              result.kind === 'text'
                ? result.text
                : result.kind === 'completed'
                  ? result.message || 'Done.'
                  : `/${invoked[1]} needs Copilot’s own app.`
            const id = `command-${Date.now()}`
            emit({ type: 'step.open', stepId: id, body: { kind: 'reply', text: reply ?? '' } })
            emit({ type: 'step.close', stepId: id, state: 'ok' })
            finish?.({ result: 'done' })
          }
        } else {
          await session!.send({
            prompt: promptText(request.parts.filter((part) => part.kind === 'text')),
            ...(files.length ? { attachments: files } : {}),
          })
          if (stopping) driver.stop()
        }
      } catch (error) {
        finish?.({ result: 'failed', error: `Copilot: ${reason(error)}${stderr.last ? `\n${stderr.last}` : ''}` })
        end()
      }
      const result = await outcome
      for (const id of steps.keys()) closeStep(id, result.result === 'done' ? 'ok' : 'failed')
      requests.drop()
      afterwards(readLimits(), readModels())
      return result
    },
    async warm(request) {
      emit = request.emit
      access = request.access
      if (!session) await open(request)
      await readCommands()
    },
    async steer(parts) {
      if (!session || !finish || stopping) return false
      const files = parts.flatMap((part) => (part.kind === 'file' ? [{ type: 'file' as const, path: part.path }] : []))
      try {
        // "immediate" goes into the turn that's running instead of waiting for it to end.
        await session.send({
          prompt: promptText(parts.filter((part) => part.kind === 'text')),
          ...(files.length ? { attachments: files } : {}),
          mode: 'immediate',
        })
        return true
      } catch {
        return false
      }
    },
    stop() {
      stopping = true
      requests.drop()
      if (session) void session.abort().catch(() => finish?.({ result: 'stopped' }))
      else finish?.({ result: 'stopped' })
    },
    reply(requestId, reply) {
      return requests.answer(requestId, reply)
    },
    close() {
      requests.drop()
      tools.close()
      end()
    },
    async discover(report) {
      emit = report
      // A session with nothing sent: the plan's models and commands, and no turn.
      if (!session) await open({})
      // A cold start (the CLI loading, signing in) takes longer than a warm conversation's answer.
      await Promise.all([readModels(DISCOVER_WAIT_MS), readCommands(DISCOVER_WAIT_MS)])
    },
  }
  return driver
}
