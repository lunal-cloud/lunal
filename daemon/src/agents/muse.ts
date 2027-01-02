import { MuseCapabilityNotGrantedError, MuseClient, type Session, type Turn } from '@muse-code/sdk'
import type { AccessMode, AgentLimits, AgentModel, PromptPart, StepBody, StepKind, TodoItem } from '@lunal/shared'
import {
  afterwards,
  DISCOVER_WAIT_MS,
  historyPreamble,
  promptText,
  reason,
  Requests,
  StderrTail,
  type Driver,
  type DriverFactory,
  type Emit,
  type RunOutcome,
} from './driver.ts'
import { describeLunalTool, goesAhead, lunalStep, SERVER } from './lunal-tools.ts'
import { ToolBridge } from './tool-bridge.ts'
import { findCommand } from '../windows.ts'

/*
 * Muse Code (Meta) through its SDK, on `muse serve` in the sandbox (the Muse
 * Session Protocol): a host and a session per chat, a turn per run. The turn's
 * items become steps and its deltas stream them; approvals come to a handler
 * and questions as notifications. Muse's own OS sandbox is off: the sandbox
 * is the isolation. It has no plan mode, so plan access denies every approval.
 */

type Json = Record<string, unknown>
type Item = {
  itemId: string
  kind: string
  status: string
  tool?: string
  args?: string
  commandText?: string
  text?: string
  visibleOutput?: string
  summary?: readonly string[]
  failureReason?: string
  messagePhase?: string
}
const str = (value: unknown) => (typeof value === 'string' ? value : '')

const parse = (text: string | undefined): Json => {
  try {
    const value = JSON.parse(text ?? '') as unknown
    return value && typeof value === 'object' ? (value as Json) : {}
  } catch {
    return {}
  }
}

const todos = (raw: unknown): TodoItem[] =>
  (Array.isArray(raw) ? (raw as Json[]) : []).map((todo) => ({
    text: str(todo.content) || str(todo.title) || str(todo.text),
    state: /complete|done/i.test(str(todo.status)) ? 'done' : /progress|active/i.test(str(todo.status)) ? 'active' : 'pending',
  }))

/** A tool call as a step, from the tool's name and arguments. */
const stepOf = (item: Item): StepBody => {
  const name = item.tool ?? ''
  const input = parse(item.args)
  const path = str(input.path) || str(input.file_path) || str(input.filePath)
  const ours = lunalStep(name, input)
  if (ours) return ours
  if (item.kind === 'userShell' || /bash|shell|exec|command/i.test(name))
    return { kind: 'shell', command: item.commandText ?? str(input.command), output: '' }
  if (/todo/i.test(name)) return { kind: 'todo', items: todos(input.todos ?? input.items) }
  if (/web_?search/i.test(name)) return { kind: 'find', scope: 'web', query: str(input.query) }
  if (/fetch/i.test(name)) return { kind: 'fetch', url: str(input.url) }
  if (/^(read|view|cat)/i.test(name)) return { kind: 'read', paths: [path] }
  if (/write|create/i.test(name)) return { kind: 'edit', changes: [{ path, op: 'create' }] }
  if (/edit|patch|replace/i.test(name)) return { kind: 'edit', changes: [{ path, op: 'modify' }] }
  if (/grep|search/i.test(name)) return { kind: 'find', scope: 'code', query: str(input.pattern) || str(input.query) }
  if (/glob|find|^ls|list/i.test(name)) return { kind: 'find', scope: 'files', query: str(input.pattern) || path }
  return { kind: 'tool', name, input, output: '' }
}

/** A Muse subscription's limits: its rolling window and its week. */
const limitsOf = (raw: unknown): AgentLimits | null => {
  const usage = raw as { tier?: string; window?: Json; weekly?: Json } | null | undefined
  if (!usage) return null
  const windows = []
  const window = usage.window
  if (window && typeof window.usedPercent === 'number') {
    const hours = Math.round((Number(window.windowDurationMins) || 300) / 60)
    windows.push({
      id: 'five_hour',
      label: `${hours}-hour`,
      usedPercent: Math.min(100, window.usedPercent),
      resetsAt: Number(window.resetsAtMs) || undefined,
    })
  }
  const weekly = usage.weekly
  if (weekly && typeof weekly.usedPercent === 'number') {
    windows.push({
      id: 'weekly',
      label: 'Weekly',
      usedPercent: Math.min(100, weekly.usedPercent),
      resetsAt: Number(weekly.resetsAtMs) || undefined,
    })
  }
  return windows.length ? { plan: usage.tier || undefined, windows, at: Date.now() } : null
}

export const museDriver: DriverFactory = (setup) => {
  let client: MuseClient | null = null
  /** The models are read once per conversation, for the model picker. */
  let modelsRead = false
  let session: Session | null = null
  let turn: Turn | null = null
  let sessionId = setup.sessionId ?? null
  /** The conversation, for the next prompt, when the session couldn't be loaded. */
  let lostHistory: string | null = null
  const stderr = new StderrTail()

  // The current run.
  let emit: Emit = () => {}
  let access: AccessMode = 'full'
  let stopping = false
  let steps = new Map<string, StepKind>()
  let closed = new Set<string>()
  let spent = { input: 0, output: 0, cached: 0 }
  const requests = new Requests(() => emit)
  const tools = new ToolBridge(() => access)

  const closeStep = (id: string, state: 'ok' | 'failed' | 'refused', error?: string) => {
    if (closed.has(id) || !steps.has(id)) return
    closed.add(id)
    emit({ type: 'step.close', stepId: id, state, error })
  }

  const onItem = (item: Item) => {
    const id = item.itemId
    if (!steps.has(id)) {
      let body: StepBody | null = null
      if (item.kind === 'agentMessage') body = { kind: 'reply', text: item.text ?? '' }
      else if (item.kind === 'reasoning') body = { kind: 'thought', text: (item.summary ?? []).join('\n\n') || (item.text ?? '') }
      else if (item.kind === 'toolCall' || item.kind === 'userShell') body = stepOf(item)
      else if (item.kind === 'compaction') emit({ type: 'notice', level: 'info', text: 'Compacting the conversation to free up context.' })
      if (!body) return
      steps.set(id, body.kind)
      emit({ type: 'step.open', stepId: id, body })
    }
    if (item.status === 'inProgress') return
    const kind = steps.get(id)!
    if ((kind === 'shell' || kind === 'tool') && item.visibleOutput)
      emit({ type: 'step.update', stepId: id, body: { kind, output: item.visibleOutput } })
    if (kind === 'reply' && item.text) emit({ type: 'step.update', stepId: id, body: { kind, text: item.text } })
    if (item.status === 'completed') closeStep(id, 'ok')
    else closeStep(id, item.status === 'rejected' ? 'refused' : 'failed', item.failureReason?.slice(0, 500))
  }

  const onDelta = (delta: { itemId: string; field?: string; delta: string }) => {
    const kind = steps.get(delta.itemId)
    if (!kind || closed.has(delta.itemId)) return
    if ((kind === 'reply' && delta.field === 'text') || (kind === 'thought' && delta.field?.startsWith('summary'))) {
      emit({ type: 'step.stream', stepId: delta.itemId, field: 'text', chunk: delta.delta })
    } else if ((kind === 'shell' || kind === 'tool') && delta.field === 'output') {
      emit({ type: 'step.stream', stepId: delta.itemId, field: 'output', chunk: delta.delta })
    }
  }

  type ApprovalRequest = Parameters<Parameters<Session['onApproval']>[0]>[0]
  const onApproval = async (request: ApprovalRequest) => {
    const choices = request.availableChoices
    const pick = (...decisions: string[]) => choices.find((choice) => decisions.includes(choice.decision)) ?? null
    const deny = pick('denied', 'abort') ?? choices[choices.length - 1]!
    const subject = request.subject
    if (access === 'full' || goesAhead(request.toolName, access))
      return { choiceId: (pick('approved', 'approvedForSession') ?? choices[0]!).choiceId }
    if (access === 'plan') return { choiceId: deny.choiceId }
    const reply = await requests.ask({
      id: `permission-${request.approvalId}`,
      stepId: request.itemId,
      kind: 'permission',
      action: subject.command ? 'shell' : subject.path ? 'edit' : 'tool',
      summary: describeLunalTool(request.toolName, parse(request.rawArgs)) ?? subject.command ?? subject.path ?? subject.kind,
    })
    const decision = reply?.kind === 'permission' ? reply.decision : 'deny'
    const chosen = decision === 'allow-always' ? pick('approvedForSession', 'approved') : decision === 'allow' ? pick('approved') : null
    return { choiceId: (chosen ?? deny).choiceId }
  }

  const onQuestion = async (params: Json) => {
    const current = session
    const userInputId = str(params.userInputId)
    if (!current || params.sessionId !== sessionId) return
    const answers = []
    for (const question of (Array.isArray(params.questions) ? params.questions : []) as Json[]) {
      const options = (Array.isArray(question.options) ? question.options : []) as Json[]
      const multiple = (question.selection as Json | undefined)?.mode === 'multiple'
      const reply = await requests.ask(
        options.length
          ? {
              id: `${userInputId}:${str(question.id)}`,
              stepId: str(params.itemId) || undefined,
              kind: 'choice',
              question: str(question.question),
              multiple,
              options: options.map((option) => ({
                id: str(option.label),
                label: str(option.label),
                hint: str(option.description) || undefined,
              })),
            }
          : { id: `${userInputId}:${str(question.id)}`, kind: 'text', question: str(question.question) },
      )
      if (!reply) return
      const questionId = str(question.id)
      if (reply.kind === 'choice')
        answers.push(multiple ? { questionId, selectedLabels: reply.chosen } : { questionId, selectedLabel: reply.chosen[0] ?? '' })
      else if (reply.kind === 'text') answers.push({ questionId, freeText: reply.text })
    }
    await current.answerUserInput(userInputId, answers).catch(() => {})
  }

  /** Why a turn failed; a rejected key shows up as logged out, which stderr explains. */
  const failureOf = (message: string | undefined) =>
    /not logged in/i.test(message ?? '') && /rejected the credential|was rejected/i.test(stderr.last)
      ? 'Meta rejected the API key. Check it in Settings.'
      : (message ?? 'the turn failed.')

  /** After a run, the account's limits. */
  const readLimits = async () => {
    const usage = await Promise.race([client?.readUsage().catch(() => null), Bun.sleep(5_000).then(() => null)])
    const limits = limitsOf(usage?.usage)
    if (limits) emit({ type: 'limits', limits })
  }

  /** Once per conversation: the models this account can use. */
  const readModels = async (waitMs = 5_000) => {
    if (modelsRead || !client) return
    modelsRead = true
    const listed = await Promise.race([client.listModels().catch(() => null), Bun.sleep(waitMs).then(() => null)])
    const models: AgentModel[] = (listed?.models ?? []).map((model) => ({
      id: model.modelId,
      label: model.displayLabel || model.modelId,
      description: model.description || undefined,
      efforts: model.reasoningEffortVariants?.map((variant) => String(variant.tier)) ?? [],
      defaultEffort: model.defaultReasoningEffort ? String(model.defaultReasoningEffort) : undefined,
    }))
    if (models.length) emit({ type: 'models', models })
  }

  const open = async (model: string | undefined) => {
    const museBin = findCommand('muse', setup.env.PATH)
    if (!museBin) throw new Error('Muse Code isn’t installed in the sandbox.')
    client = await MuseClient.spawn({
      museBin,
      args: ['serve', '--trust-workspace', '--disable-sandbox'],
      cwd: setup.cwd,
      env: { ...process.env, ...setup.env },
      clientInfo: { name: 'lunal', version: '1' },
      onStderr: (chunk) => stderr.push(chunk),
    })
    client.onNotification((notification) => {
      const params = (notification as unknown as { params: Json }).params
      if (notification.method === 'userInput/requested') void onQuestion(params)
      else if (notification.method === 'usage/changed') {
        const limits = limitsOf(params)
        if (limits) emit({ type: 'limits', limits })
      }
    })
    const bridge = await tools.command()
    const server = bridge && { transport: 'stdio' as const, ...bridge, mode: 'optional' as const, framing: 'lineDelimitedJson' as const }
    /** Opens a session with our tools, or without where the host doesn't let one bring its own servers. */
    const withTools = <T>(run: (options: { config?: { mcpServers: Record<string, NonNullable<typeof server>> } }) => Promise<T>) =>
      server
        ? run({ config: { mcpServers: { [SERVER]: server } } }).catch((error: unknown) => {
            if (error instanceof MuseCapabilityNotGrantedError) return run({})
            throw error
          })
        : run({})
    const host = client
    const resumed = sessionId
      ? await withTools((options) => host.resumeSession({ sessionId: sessionId!, onApproval, ...options })).catch(() => null)
      : null
    // Its session didn't come back: the conversation goes with the next prompt instead.
    if (sessionId && !resumed && setup.history) lostHistory = setup.history
    session =
      resumed ??
      (await withTools((options) => host.startSession({ workspaceRoot: setup.cwd, ...options, ...(model ? { modelId: model } : {}) })))
    session.onApproval(onApproval)
    if (session.sessionId !== sessionId) {
      sessionId = session.sessionId
      emit({ type: 'run.session', sessionId })
    }
  }

  /** A prompt's parts as Muse takes them: the text, then the pictures. */
  const inputOf = (parts: PromptPart[], preamble = '') => [
    { type: 'text' as const, text: preamble + promptText(parts) },
    ...parts.flatMap((part) => (part.kind === 'image' ? [{ type: 'image' as const, base64Data: part.base64, mediaType: part.mime }] : [])),
  ]

  const driver: Driver = {
    async run(request) {
      emit = request.emit
      access = request.access
      stopping = false
      steps = new Map()
      closed = new Set()
      spent = { input: 0, output: 0, cached: 0 }
      let outcome: RunOutcome
      try {
        if (!session) await open(request.model)
        const current = session!
        // Approvals reach the handler in every mode; it decides by access.
        await current.setApprovalMode('promptUnmatched').catch(() => {})
        if (request.model) await current.setModel({ modelId: request.model }).catch(() => {})
        const input = inputOf(request.parts, lostHistory ? historyPreamble(lostHistory) : '')
        lostHistory = null
        // Stopped before there was a turn to stop.
        if (stopping) throw new Error('Stopped.')
        turn = await current.sendUserTurn({ input, ...(request.effort ? { reasoningEffort: request.effort as never } : {}) })
        const live = turn
        if (stopping) driver.stop()
        const deltas = (async () => {
          for await (const delta of live.deltas()) onDelta(delta)
        })().catch(() => {})
        for await (const item of live.items()) onItem(item as unknown as Item)
        const ended = await live.completed
        await deltas
        if (ended.kind === 'completed') {
          const usage = ended.params.usage
          if (usage) {
            spent = {
              input: usage.inputTokens + (usage.cacheReadTokens ?? 0),
              output: usage.outputTokens,
              cached: usage.cacheReadTokens ?? usage.cachedTokens,
            }
            emit({
              type: 'usage',
              usage: { inputTokens: spent.input, outputTokens: spent.output, cachedTokens: spent.cached || undefined },
            })
          }
          const terminal = ended.params.terminal
          outcome =
            stopping || terminal === 'cancelled'
              ? { result: 'stopped' }
              : terminal === 'completed'
                ? { result: 'done' }
                : { result: 'failed', error: `Muse Code: ${failureOf(ended.params.error?.message ?? ended.params.reason)}` }
        } else outcome = stopping ? { result: 'stopped' } : { result: 'failed', error: 'Muse Code: the turn ended without an answer.' }
      } catch (error) {
        outcome = stopping
          ? { result: 'stopped' }
          : { result: 'failed', error: `Muse Code: ${reason(error)}${stderr.last ? `\n${stderr.last}` : ''}` }
      }
      turn = null
      for (const id of steps.keys()) closeStep(id, outcome.result === 'done' ? 'ok' : 'failed')
      requests.drop()
      afterwards(readLimits(), readModels())
      return outcome
    },
    async warm(request) {
      emit = request.emit
      access = request.access
      if (!session) await open(request.model)
    },
    async steer(parts) {
      const live = turn
      if (!live || stopping) return false
      try {
        // Refused once that turn is over (its id no longer the running one's): it goes as the next turn then.
        const answer = await live.steer({ input: inputOf(parts) })
        return answer.status === 'accepted'
      } catch {
        return false
      }
    },
    stop() {
      stopping = true
      requests.drop()
      void turn?.interrupt().catch(() => {})
    },
    reply(requestId, reply) {
      return requests.answer(requestId, reply)
    },
    close() {
      requests.drop()
      tools.close()
      const current = client
      client = null
      session = null
      void current?.close().catch(() => {})
    },
    async discover(report) {
      emit = report
      // A session with nothing sent: the account's models, and no turn.
      if (!client) await open(undefined)
      await readModels(DISCOVER_WAIT_MS)
    },
  }
  return driver
}
