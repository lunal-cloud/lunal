import {
  claudePlanLimits,
  withFullName,
  type AccessMode,
  type AgentCommand,
  type AgentLimits,
  type AgentModel,
  type PromptPart,
  type RequestReply,
  type StepBody,
  type StepKind,
} from '@lunal/shared'
import {
  afterwards,
  DISCOVER_WAIT_MS,
  reason,
  Requests,
  StderrTail,
  type Driver,
  type DriverFactory,
  type Emit,
  type RunOutcome,
  type RunRequest,
} from './driver.ts'
import { findCommand } from '../windows.ts'

/*
 * Agents whose SDK works like Claude’s Agent SDK (Claude Code):
 * query() on the agent's CLI, kept open for the whole conversation and fed a
 * user message per run; it streams the reply as it's written (stream events),
 * reports tool calls and their results as assistant and user messages, asks
 * permission and questions through canUseTool, and ends each run with a
 * result. Each agent gives its tools' names and how to open the query.
 *
 * Claude steers: a message pushed while a turn runs is folded into it at the
 * next tool round, or runs as another cycle right after it. Each result names
 * the messages it took in (user_message_uuids), so the run goes on until a
 * result has taken in every steer.
 */

type Json = Record<string, unknown>
type SlashCommand = { name: string; description?: string; argumentHint?: string }
const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** A user message, as these SDKs take them. */
export interface UserMessage {
  type: 'user'
  message: { role: 'user'; content: Json[] }
  parent_tool_use_id: null
  session_id: string
  /** Named by the results that take it in. */
  uuid?: string
  /** For a steer: "next" folds it in at the next tool round, "later" runs it after the turn. */
  priority?: 'now' | 'next' | 'later'
}

/** What canUseTool is told beside the tool and its input. */
export interface AskOptions {
  toolUseID?: string
  suggestions?: unknown[] | null
  decisionReason?: string
}
export type Permission = { behavior: 'allow'; updatedInput: Json; updatedPermissions?: unknown[] } | { behavior: 'deny'; message: string }

/** The open query: messages out, and the controls these SDKs share. */
export interface OpenQuery extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>
  setPermissionMode(mode: string): Promise<unknown>
  setModel(model: string): Promise<unknown>
  /** The models this account can use (Claude Code's /model list). */
  supportedModels?(): Promise<
    { value: string; displayName: string; description?: string; supportsEffort?: boolean; supportedEffortLevels?: string[] }[]
  >
  /** The slash commands this session takes: built-in, skills, the project's. */
  supportedCommands?(): Promise<{ name: string; description?: string; argumentHint?: string }[]>
  close(): unknown
}

export interface QueryAgent {
  /** For messages: "Claude Code stopped." */
  name: string
  /** Its CLI, found on the sandbox's PATH. */
  command: string
  /** The SDK's permission mode for each access level. canUseTool allows everything in full access, for modes that still call it. */
  modes: Record<AccessMode, string>
  /** The tool it asks the user questions with, if any. */
  questionTool: string | null
  /** It takes a message in while a turn runs, and its results say which (see above). */
  steers: boolean
  shellTools: Set<string>
  editTools: Set<string>
  /** A tool call as a step. */
  stepOf(name: string, input: Json): StepBody
  /** What a permission request says for a tool, where its name alone wouldn't do. */
  describeTool?(name: string, input: Json): string | null
  /** A tool the user needn't be asked about, at this access. */
  goesAhead?(name: string, access: AccessMode): boolean
  open(options: {
    prompt: AsyncIterable<UserMessage>
    cwd: string
    env: Record<string, string>
    executable?: string
    permissionMode: string
    /** The conversation's access now, for tools of ours it's given. */
    access: () => AccessMode
    canUseTool: (name: string, input: Json, options: AskOptions) => Promise<Permission>
    stderr: (data: string) => void
    resume?: string
    model?: string
    effort?: string
  }): OpenQuery
}

/** A tool result's text. */
const resultText = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((part: Json) => (part.type === 'text' ? str(part.text) : '')).join('\n')
  return ''
}

/** A queue the query reads its user messages from: one per run, for as long as the conversation lasts. */
class Inbox implements AsyncIterable<UserMessage> {
  private queued: UserMessage[] = []
  private waiting: ((result: IteratorResult<UserMessage>) => void) | null = null
  private closed = false

  push(message: UserMessage) {
    if (this.waiting) {
      const resolve = this.waiting
      this.waiting = null
      resolve({ value: message, done: false })
    } else this.queued.push(message)
  }

  close() {
    this.closed = true
    this.waiting?.({ value: undefined, done: true })
    this.waiting = null
  }

  [Symbol.asyncIterator](): AsyncIterator<UserMessage> {
    return {
      next: () => {
        const message = this.queued.shift()
        if (message) return Promise.resolve({ value: message, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiting = resolve))
      },
    }
  }
}

/** The largest context window among the models a run used. */
const contextWindow = (modelUsage: unknown) => {
  const sizes = Object.values((modelUsage ?? {}) as Record<string, Json>).map((usage) => Number(usage.contextWindow) || 0)
  return Math.max(0, ...sizes) || undefined
}

const LIMIT_WINDOWS: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'Weekly',
  seven_day_opus: 'Weekly (Opus)',
  seven_day_sonnet: 'Weekly (Sonnet)',
}

/** A subscription limit the agent ran into or neared (one window per report). */
const limitsOf = (info: Json): AgentLimits | null => {
  const kind = str(info.rateLimitType)
  const label = LIMIT_WINDOWS[kind]
  if (!label || typeof info.utilization !== 'number') return null
  const id = kind === 'seven_day' ? 'weekly' : kind.replace('seven_day', 'weekly')
  const used = info.utilization <= 1 ? info.utilization * 100 : info.utilization
  return {
    windows: [
      {
        id,
        label,
        usedPercent: Math.min(100, used),
        resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt * (info.resetsAt < 1e12 ? 1000 : 1) : undefined,
      },
    ],
    blocked: info.status === 'rejected',
    at: Date.now(),
  }
}

/** A prompt's parts as these SDKs take them. */
const contentOf = (parts: PromptPart[]) =>
  parts.map((part) =>
    part.kind === 'text'
      ? { type: 'text' as const, text: part.text }
      : part.kind === 'file'
        ? { type: 'text' as const, text: `@${part.path}` }
        : { type: 'image' as const, source: { type: 'base64' as const, media_type: part.mime, data: part.base64 } },
  )

export const queryDriver =
  (agent: QueryAgent): DriverFactory =>
  (setup) => {
    let conversation: { query: OpenQuery; inbox: Inbox } | null = null
    let sessionId = setup.sessionId ?? null
    let effort: string | undefined
    let mode: string | null = null
    let model: string | null = null
    const stderr = new StderrTail()
    let requestSeq = 0

    // The current run.
    let emit: Emit = () => {}
    let access: AccessMode = 'full'
    let finish: ((outcome: RunOutcome) => void) | null = null
    let stopping = false
    /** The run's steers no result has taken in yet, by uuid. */
    let steered = new Set<string>()
    /** The message the turn was last cut short for, until a result has taken it in: the cut's own result ends nothing. */
    let cut: { uuid: string; parts: PromptPart[] } | null = null
    /** What the latest model call put in the context window. */
    let contextTokens = 0
    let steps = new Map<string, StepKind>()
    /** Streaming blocks of the message being written: index → step (null for a thought with nothing to show yet). */
    let blocks = new Map<number, { id: string; kind: 'reply' | 'thought'; open: boolean }>()
    let messageId = ''
    /** Messages whose text came as stream events; any other assistant text is shown whole. */
    const streamed = new Set<string>()
    const requests = new Requests(() => emit)

    /** The SDK asking whether a tool may run (or asking the user a question through one). */
    const canUseTool = async (name: string, input: Json, options: AskOptions): Promise<Permission> => {
      const toolId = options.toolUseID || undefined

      if (name === agent.questionTool) {
        const answers: Record<string, string> = {}
        for (const question of (Array.isArray(input.questions) ? input.questions : []) as Json[]) {
          const choices = (Array.isArray(question.options) ? question.options : []) as Json[]
          const reply = await requests.ask({
            id: `question-${++requestSeq}`,
            stepId: toolId,
            kind: 'choice',
            question: str(question.question),
            multiple: question.multiSelect === true,
            options: choices.map((option) => ({
              id: str(option.label),
              label: str(option.label),
              hint: str(option.description) || undefined,
            })),
          })
          if (!reply || reply.kind !== 'choice') return { behavior: 'deny', message: 'The user didn’t answer.' }
          answers[str(question.question)] = reply.chosen.join(', ')
        }
        return { behavior: 'allow', updatedInput: { ...input, answers } }
      }

      if (access === 'full' || agent.goesAhead?.(name, access)) return { behavior: 'allow', updatedInput: input }
      const reply: RequestReply | null = await requests.ask({
        id: `permission-${++requestSeq}`,
        stepId: toolId,
        kind: 'permission',
        action: agent.shellTools.has(name) ? 'shell' : agent.editTools.has(name) ? 'edit' : 'tool',
        summary: agent.shellTools.has(name)
          ? str(input.command)
          : agent.editTools.has(name)
            ? str(input.file_path) || str(input.path) || name
            : (agent.describeTool?.(name, input) ?? name),
        detail: options.decisionReason || str(input.description) || undefined,
      })
      if (reply?.kind === 'permission' && reply.decision !== 'deny') {
        const always = reply.decision === 'allow-always' && options.suggestions?.length ? options.suggestions : null
        return { behavior: 'allow', updatedInput: input, ...(always ? { updatedPermissions: always } : {}) }
      }
      return { behavior: 'deny', message: 'The user said no.' }
    }

    const closeBlocks = () => {
      for (const block of blocks.values()) if (block.open) emit({ type: 'step.close', stepId: block.id, state: 'ok' })
      blocks = new Map()
    }

    const onStreamEvent = (event: Json) => {
      switch (event.type) {
        case 'message_start':
          messageId = str((event.message as Json | undefined)?.id) || `message-${++requestSeq}`
          streamed.add(messageId)
          return
        case 'content_block_start': {
          const block = (event.content_block ?? {}) as Json
          const index = Number(event.index)
          if (block.type === 'text' || block.type === 'thinking') {
            const kind = block.type === 'text' ? 'reply' : 'thought'
            blocks.set(index, { id: `${messageId}:${index}`, kind, open: false })
          }
          return
        }
        case 'content_block_delta': {
          const block = blocks.get(Number(event.index))
          const delta = (event.delta ?? {}) as Json
          const text = delta.type === 'text_delta' ? str(delta.text) : delta.type === 'thinking_delta' ? str(delta.thinking) : ''
          if (!block || !text) return
          if (!block.open) {
            block.open = true
            emit({ type: 'step.open', stepId: block.id, body: { kind: block.kind, text } })
          } else emit({ type: 'step.stream', stepId: block.id, field: 'text', chunk: text })
          return
        }
        case 'content_block_stop': {
          const index = Number(event.index)
          const block = blocks.get(index)
          if (block?.open) emit({ type: 'step.close', stepId: block.id, state: 'ok' })
          blocks.delete(index)
          return
        }
      }
    }

    const onMessage = (message: Json) => {
      // Inside a helper agent: its own steps stay inside its delegate step.
      if (message.parent_tool_use_id) return
      switch (message.type) {
        case 'system':
          if (message.subtype === 'init' && str(message.session_id) && message.session_id !== sessionId) {
            sessionId = str(message.session_id)
            emit({ type: 'run.session', sessionId })
          } else if (message.subtype === 'commands_changed' && Array.isArray(message.commands)) {
            sendCommands(message.commands as SlashCommand[])
          } else if (message.subtype === 'compact_boundary') {
            emit({ type: 'notice', level: 'info', text: 'Compacted the conversation to free up context.' })
          }
          return
        case 'stream_event':
          return onStreamEvent((message.event ?? {}) as Json)
        case 'rate_limit_event': {
          const limits = limitsOf((message.rate_limit_info ?? {}) as Json)
          if (limits) emit({ type: 'limits', limits })
          return
        }
        case 'assistant': {
          const call = ((message.message ?? {}) as Json).usage as Json | undefined
          if (call)
            contextTokens =
              (Number(call.input_tokens) || 0) +
              (Number(call.cache_read_input_tokens) || 0) +
              (Number(call.cache_creation_input_tokens) || 0) +
              (Number(call.output_tokens) || 0)
          const content = (((message.message ?? {}) as Json).content ?? []) as Json[]
          // Built-in commands (/usage, /cost, /context…) answer with a whole
          // message and no stream events: show its text as the reply.
          const id = str(((message.message ?? {}) as Json).id)
          if (!streamed.has(id)) {
            content.forEach((block, index) => {
              const text = block.type === 'text' ? str(block.text).trim() : ''
              if (!text) return
              const stepId = `${id || `message-${++requestSeq}`}:${index}`
              emit({ type: 'step.open', stepId, body: { kind: 'reply', text } })
              emit({ type: 'step.close', stepId, state: 'ok' })
            })
          }
          for (const block of content) {
            if (block.type !== 'tool_use') continue
            const id = str(block.id)
            if (steps.has(id)) continue
            const body = agent.stepOf(str(block.name), (block.input ?? {}) as Json)
            steps.set(id, body.kind)
            emit({ type: 'step.open', stepId: id, body })
          }
          return
        }
        case 'user': {
          const content = (((message.message ?? {}) as Json).content ?? []) as Json[]
          if (!Array.isArray(content)) return
          for (const block of content) {
            if (block.type !== 'tool_result') continue
            const id = str(block.tool_use_id)
            const kind = steps.get(id)
            if (!kind) continue
            // Cut off by the user (a stop, or a message sent now): the SDK words that as them refusing the tool.
            const cutOff = (stopping || !!cut) && block.is_error === true && /user doesn['’]t want to/i.test(resultText(block.content))
            const text = cutOff ? '' : resultText(block.content)
            if (text && (kind === 'shell' || kind === 'tool' || kind === 'delegate'))
              emit({ type: 'step.update', stepId: id, body: { kind, output: text } })
            const refused = block.is_error === true && /denied|rejected|said no|permission/i.test(text)
            emit({
              type: 'step.close',
              stepId: id,
              state: block.is_error === true ? (refused ? 'refused' : 'failed') : 'ok',
              error: block.is_error === true && !refused && text ? text.slice(0, 500) : undefined,
            })
          }
          return
        }
        case 'result': {
          closeBlocks()
          const usage = (message.usage ?? {}) as Json
          const input =
            (Number(usage.input_tokens) || 0) +
            (Number(usage.cache_creation_input_tokens) || 0) +
            (Number(usage.cache_read_input_tokens) || 0)
          emit({
            type: 'usage',
            usage: {
              inputTokens: input,
              outputTokens: Number(usage.output_tokens) || 0,
              cachedTokens: Number(usage.cache_read_input_tokens) || undefined,
              costUsd: typeof message.total_cost_usd === 'number' ? message.total_cost_usd : undefined,
              contextTokens: contextTokens || undefined,
              contextLimit: contextWindow(message.modelUsage),
            },
          })
          const failed = message.is_error === true || message.subtype !== 'success'
          const taken = [
            ...(Array.isArray(message.user_message_uuids) ? (message.user_message_uuids as unknown[]).map(String) : []),
            str(message.user_message_uuid),
          ]
          for (const uuid of taken) steered.delete(uuid)
          if (cut && !stopping && message.subtype === 'error_during_execution') {
            // Cut short, as asked: the agent goes on with what's waiting. If the message itself was caught in it, it goes again.
            if (!steered.has(cut.uuid)) {
              const { parts } = cut
              cut = null
              add(parts)
            }
            return
          }
          if (cut && !steered.has(cut.uuid)) cut = null
          // Steers this cycle didn't take in run as the next cycle: the run goes on for them. (A CLI whose
          // results don't say which messages they took gives no way to tell: its run ends here.)
          const tracked = Array.isArray(message.user_message_uuids) || typeof message.user_message_uuid === 'string'
          if (steered.size && tracked && !failed && !stopping) return
          if (steered.size) {
            // Left over after a stop or a failure, they'd run as a cycle nobody follows: the agent starts afresh next time.
            steered = new Set()
            queueMicrotask(end)
          }
          if (stopping) return finish?.({ result: 'stopped' })
          const errors = Array.isArray(message.errors) ? (message.errors as unknown[]).map(String).join('\n') : ''
          finish?.(
            failed
              ? { result: 'failed', error: str(message.result) || errors || `${agent.name} stopped (${str(message.subtype)}).` }
              : { result: 'done' },
          )
          return
        }
      }
    }

    /** Opens the conversation: the SDK starts the sandbox's agent CLI and reads messages from the inbox. */
    const start = (request: Omit<RunRequest, 'runId' | 'parts'>) => {
      effort = request.effort
      mode = agent.modes[request.access]
      model = request.model ?? null
      const inbox = new Inbox()
      const current = agent.open({
        prompt: inbox,
        cwd: setup.cwd,
        env: { ...process.env, ...setup.env } as Record<string, string>,
        executable: findCommand(agent.command, setup.env.PATH) ?? undefined,
        permissionMode: mode,
        access: () => access,
        canUseTool,
        stderr: (data) => stderr.push(data),
        resume: sessionId ?? undefined,
        model: request.model,
        effort: request.effort,
      })
      const opened = { query: current, inbox }
      conversation = opened
      void (async () => {
        let error: unknown = null
        try {
          for await (const message of current) onMessage(message as unknown as Json)
        } catch (cause) {
          error = cause
        }
        if (conversation === opened) conversation = null
        requests.drop()
        const detail = stderr.last || (error ? reason(error) : '')
        finish?.(stopping ? { result: 'stopped' } : { result: 'failed', error: `${agent.name} stopped${detail ? `: ${detail}` : '.'}` })
      })()
    }

    const end = () => {
      const current = conversation
      conversation = null
      current?.inbox.close()
      current?.query.close()
    }

    /** After a run, the subscription's 5-hour and weekly limits, where the SDK reports them (Claude's /usage data). */
    const readPlanLimits = async () => {
      const query = conversation?.query as
        | { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (options: { skipBehaviors: boolean }) => Promise<unknown> }
        | undefined
      if (!query?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) return
      const usage = (await Promise.race([
        query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).catch(() => null),
        Bun.sleep(5_000).then(() => null),
      ])) as Json | null
      if (!usage?.rate_limits_available) return
      const limits = claudePlanLimits(
        usage.rate_limits as Json,
        typeof usage.subscription_type === 'string' ? usage.subscription_type : null,
      )
      if (limits) emit({ type: 'limits', limits })
    }

    /** Once per conversation (and when they change): the slash commands, for the prompt box. */
    let commandsRead = false
    const sendCommands = (listed: SlashCommand[]) => {
      const commands: AgentCommand[] = listed
        .filter((command) => command.name)
        .map((command) => ({
          name: command.name.replace(/^\//, ''),
          description: command.description || undefined,
          hint: command.argumentHint || undefined,
        }))
      if (commands.length) emit({ type: 'commands', commands })
    }
    const readCommands = async (waitMs = 5_000) => {
      const query = conversation?.query
      if (commandsRead || !query?.supportedCommands) return
      commandsRead = true
      const listed = await Promise.race([query.supportedCommands().catch(() => null), Bun.sleep(waitMs).then(() => null)])
      if (listed) sendCommands(listed)
    }

    /** Once per conversation: the models the agent offers, for the model picker. */
    let modelsRead = false
    const readModels = async (waitMs = 5_000) => {
      const query = conversation?.query
      if (modelsRead || !query?.supportedModels) return
      modelsRead = true
      const listed = await Promise.race([query.supportedModels().catch(() => null), Bun.sleep(waitMs).then(() => null)])
      const models: AgentModel[] = (listed ?? [])
        .filter((model) => model.value)
        .map((model) => ({
          id: model.value,
          label: model.displayName || model.value,
          description: model.description || undefined,
          efforts: model.supportedEffortLevels ?? (model.supportsEffort === false ? [] : undefined),
        }))
        .map(withFullName)
      if (models.length) emit({ type: 'models', models })
    }

    /** Gives the running turn more. */
    const add = (parts: PromptPart[], priority: 'next' | 'later' = 'next') => {
      const uuid = crypto.randomUUID()
      steered.add(uuid)
      conversation?.inbox.push({
        type: 'user',
        message: { role: 'user', content: contentOf(parts) },
        parent_tool_use_id: null,
        session_id: sessionId ?? '',
        uuid,
        priority,
      })
      return uuid
    }

    const driver: Driver = {
      async run(request) {
        emit = request.emit
        access = request.access
        stopping = false
        steered = new Set()
        cut = null
        steps = new Map()
        blocks = new Map()
        const outcome = new Promise<RunOutcome>((resolve) => {
          finish = (value) => {
            finish = null
            resolve(value)
          }
        })
        try {
          // Effort is fixed when the agent starts: a different one means starting again (same session).
          if (conversation && request.effort !== effort) end()
          if (!conversation) start(request)
          else {
            const next = agent.modes[request.access]
            if (next !== mode) {
              await conversation.query.setPermissionMode(next)
              mode = next
            }
            if (request.model && request.model !== model) {
              await conversation.query.setModel(request.model)
              model = request.model
            }
          }
          // Stopped before it had anything to stop.
          if (stopping) finish?.({ result: 'stopped' })
          else
            conversation?.inbox.push({
              type: 'user',
              message: { role: 'user', content: contentOf(request.parts) },
              parent_tool_use_id: null,
              session_id: sessionId ?? '',
            })
        } catch (error) {
          finish?.({ result: 'failed', error: reason(error) })
        }
        const result = await outcome
        requests.drop()
        afterwards(readPlanLimits(), readModels(), readCommands())
        return result
      },
      async warm(request) {
        // With an empty inbox: the CLI loads, picks its session up, and waits.
        if (conversation) return
        emit = request.emit
        access = request.access
        start(request)
      },
      async steer(parts) {
        if (!agent.steers || !finish || !conversation || stopping) return false
        // While the agent waits on the user, "next" would cancel that wait: it goes after the turn then.
        add(parts, requests.open ? 'later' : 'next')
        return true
      },
      interject: agent.steers
        ? async (parts) => {
            if (!finish || !conversation || stopping) return false
            requests.drop()
            // The cut first, so it can't catch the message. What was sent before stays queued, and is read with it.
            void conversation.query.interrupt().catch(() => {})
            cut = { uuid: add(parts), parts }
            return true
          }
        : undefined,
      stop() {
        stopping = true
        requests.drop()
        if (conversation) void conversation.query.interrupt().catch(() => finish?.({ result: 'stopped' }))
        else finish?.({ result: 'stopped' })
      },
      reply(requestId, reply) {
        return requests.answer(requestId, reply)
      },
      close() {
        requests.drop()
        end()
      },
      async discover(report) {
        emit = report
        // Opened with nothing in its inbox: the agent starts and answers questions, but has no turn to take.
        if (!conversation) start({ access: 'plan', emit: report })
        // A cold start (the CLI loading, signing in) takes longer than a warm conversation's answer.
        await Promise.all([readModels(DISCOVER_WAIT_MS), readCommands(DISCOVER_WAIT_MS)])
      },
    }
    return driver
  }
