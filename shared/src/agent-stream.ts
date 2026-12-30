/*
 * The agent stream: one language for every coding agent Lunal runs.
 *
 * Each agent speaks its own protocol. The daemon's driver for it (one per
 * agent) translates both ways, so nothing above the daemon knows or cares
 * which agent is working:
 *
 *   web app ── AgentInput ──▶ core ──▶ daemon ──▶ driver ──▶ the agent
 *   web app ◀── AgentEvent ── core ◀── daemon ◀── driver ◀── the agent
 *
 * A run is one prompt and everything the agent does for it, up to its final
 * reply. It's made of steps (a reply, a thought, a shell command, an edit…)
 * that open, fill in as the agent streams, and close. An agent that needs the
 * user (a permission, a question) asks with a request and waits for a reply.
 *
 * Events are small and ordered, so they can be streamed live and stored as
 * they come. `foldRun` turns them into the run's current picture; core keeps
 * that picture and the web app renders it, from the same code.
 */

// ── What goes in ──

/** How much an agent may do on its own. */
export type AccessMode =
  /** Anything, no questions: the sandbox is the boundary. */
  | 'full'
  /** Reads freely; asks before running commands or changing files. */
  | 'confirm'
  /** Reads and plans only: no commands, no changes. */
  | 'plan'

export type PromptPart =
  | { kind: 'text'; text: string }
  /** A pasted or attached image. */
  | { kind: 'image'; mime: string; base64: string }
  /** A file in the sandbox the user pointed at (relative to the work folder). */
  | { kind: 'file'; path: string }

/** What the app sends to an agent. */
export type AgentInput =
  /** Starts a run. Follow-ups in the same chat continue the agent's session. */
  | {
      type: 'prompt'
      runId: string
      parts: PromptPart[]
      model?: string
      effort?: string
      access: AccessMode
    }
  /**
   * More from the user while the run works: the agent takes it in as soon as
   * it can (at its next step), without stopping. One that can't steer has its
   * turn stopped, and gets it as the next turn of the same run at once.
   * With `now` it isn't waited for: what the agent is doing is cut short, and
   * it goes on with this. (An older daemon doesn't look at it.)
   */
  | { type: 'steer'; runId: string; steerId: string; parts: PromptPart[]; shown: SteerShown; now?: boolean }
  /** Stops the run as soon as the agent can. */
  | { type: 'stop'; runId: string }
  /** Answers a request the agent made. */
  | { type: 'reply'; runId: string; requestId: string; reply: RequestReply }

/** A file sent with a steer, as the run shows it (its bytes stay with core). */
export interface SteerFile {
  id: string
  name: string
  mime: string
  size: number
}

/** A steer as the run shows it: what the user typed and the files they sent, not what the agent got. */
export interface SteerShown {
  text: string
  files?: SteerFile[]
}

// ── What comes out ──

export type RunResult = 'done' | 'failed' | 'stopped'
export type StepState = 'running' | 'ok' | 'failed' | 'refused'

export interface FileChange {
  /** Relative to the work folder. */
  path: string
  op: 'create' | 'modify' | 'delete' | 'move'
  /** Where it moved from. */
  from?: string
  /** A unified diff, when the agent gives one. */
  diff?: string
}

export interface TodoItem {
  text: string
  state: 'pending' | 'active' | 'done'
}

/** The kinds of step, each with what it carries. */
export type StepBody =
  /** Text for the user. The run's last reply is its answer. */
  | { kind: 'reply'; text: string }
  /** The agent thinking out loud (when it shares it). */
  | { kind: 'thought'; text: string }
  | { kind: 'shell'; command: string; cwd?: string; output: string; exitCode?: number }
  | { kind: 'edit'; changes: FileChange[] }
  | { kind: 'read'; paths: string[] }
  /** Looking for something: file names, code, or the web. */
  | { kind: 'find'; scope: 'files' | 'code' | 'web'; query: string; hits?: number }
  /** Fetching a page. */
  | { kind: 'fetch'; url: string }
  /** The agent's own to-do list, replaced whole each time it changes. */
  | { kind: 'todo'; items: TodoItem[] }
  /** Work handed to a helper agent. */
  | { kind: 'delegate'; task: string; helper?: string; output: string }
  /** Any other tool: an MCP server's, or one without a kind of its own. */
  | { kind: 'tool'; name: string; source?: string; input?: unknown; output: string }
  /**
   * The user's word while the run worked (AgentInput 'steer'): running until
   * the agent takes it in, ok once it has.
   */
  | ({ kind: 'steer' } & SteerShown)

export type StepKind = StepBody['kind']

/** A step as the run keeps it. */
export type Step = StepBody & {
  id: string
  state: StepState
  error?: string
  startedAt: number
  endedAt?: number
}

/** The text a step grows by as the agent streams. */
export type StreamField = 'text' | 'output'

/** Something the agent needs from the user before it goes on. */
export type UserRequest = { id: string; stepId?: string } & (
  | {
      kind: 'permission'
      /** What it wants to do. */
      action: 'shell' | 'edit' | 'tool' | 'other'
      /** One line: the command, the file, the tool. */
      summary: string
      detail?: string
    }
  | { kind: 'choice'; question: string; options: { id: string; label: string; hint?: string }[]; multiple: boolean }
  | { kind: 'text'; question: string }
)

export type RequestReply =
  | { kind: 'permission'; decision: 'allow' | 'allow-always' | 'deny' }
  | { kind: 'choice'; chosen: string[] }
  | { kind: 'text'; text: string }

export interface Usage {
  inputTokens: number
  outputTokens: number
  /** Input served from the provider's cache (counted in inputTokens). */
  cachedTokens?: number
  /** How much of the context window the conversation fills now. */
  contextTokens?: number
  contextLimit?: number
  /** What the run cost, when the agent knows. */
  costUsd?: number
}

/** One usage limit of the account the agent runs on: a 5-hour window, a week, a monthly allowance. */
export interface LimitWindow {
  /** Stable per kind of limit, so later reports replace earlier ones: "five_hour", "weekly", "premium". */
  id: string
  label: string
  /** 0–100. */
  usedPercent: number
  /** When it starts over, in ms since the epoch. */
  resetsAt?: number
}

/** The account's limits as the agent last reported them. */
/** A model an agent offers, as the agent itself lists it. */
export interface AgentModel {
  /** What the agent takes to pick it. */
  id: string
  /** Other ids the same model goes by, so a choice saved under one still finds it. */
  aliases?: string[]
  label: string
  description?: string
  /** The reasoning efforts this model takes, as the agent lists them: [] for none, absent when the agent doesn't say. */
  efforts?: string[]
  defaultEffort?: string
}

/**
 * A model's full name, where the agent names it by family ("Opus") and puts
 * the full name first in its description ("Opus 5.5 · For complex work…", as
 * Claude Code does): the full name becomes the label, the rest the
 * description, and a default says which model it is ("Default (Sonnet 5.5)").
 * Others are returned as they are.
 */
export const withFullName = (model: AgentModel): AgentModel => {
  const [first, ...rest] = (model.description ?? '').split(' · ')
  const full = first?.trim()
  if (!full || full.length > 40 || model.label === full || model.label.startsWith(`Default (${full})`)) return model
  const label = full.toLowerCase().startsWith(model.label.toLowerCase())
    ? full
    : /^default\b/i.test(model.label)
      ? `Default (${full})`
      : null
  return label ? { ...model, label, description: rest.join(' · ') || undefined } : model
}

/** A slash command an agent offers (its own, a skill, a project's): typed as "/name arguments". */
export interface AgentCommand {
  /** Without the slash. */
  name: string
  description?: string
  /** What the arguments look like: "<file> [focus]". */
  hint?: string
}

export interface AgentLimits {
  /** The plan, when the agent says: "Max", "Plus", "Pro"… */
  plan?: string
  windows: LimitWindow[]
  /** Credits or overage, in the provider's words ("$12.40 left"). */
  credits?: string
  /** The agent can't run until a limit resets. */
  blocked?: boolean
  /** When this was read, in ms since the epoch. */
  at: number
}

/** Folds a new report into what was known: windows it names replace theirs, others stay. */
export const mergeLimits = (known: AgentLimits | null | undefined, next: AgentLimits): AgentLimits => {
  const windows = new Map((known?.windows ?? []).map((window) => [window.id, window]))
  for (const window of next.windows) windows.set(window.id, window)
  return {
    plan: next.plan ?? known?.plan,
    credits: next.credits ?? known?.credits,
    blocked: next.blocked,
    windows: [...windows.values()],
    at: next.at,
  }
}

const CLAUDE_WINDOWS: [key: string, id: string, label: string][] = [
  ['five_hour', 'five_hour', '5-hour'],
  ['seven_day', 'weekly', 'Weekly'],
  ['seven_day_opus', 'weekly_opus', 'Weekly (Opus)'],
  ['seven_day_sonnet', 'weekly_sonnet', 'Weekly (Sonnet)'],
]

/**
 * A Claude subscription's limits from the windows Claude reports (its usage
 * endpoint, and the SDK's /usage data): five_hour, seven_day… each with a
 * utilization in percent and an ISO reset time. Null when there are none.
 */
export const claudePlanLimits = (windows: Record<string, unknown> | null | undefined, plan?: string | null): AgentLimits | null => {
  const found: LimitWindow[] = []
  for (const [key, id, label] of CLAUDE_WINDOWS) {
    const window = windows?.[key] as { utilization?: unknown; resets_at?: unknown } | null | undefined
    if (typeof window?.utilization !== 'number') continue
    const resetsAt = typeof window.resets_at === 'string' ? Date.parse(window.resets_at) : NaN
    found.push({
      id,
      label,
      usedPercent: Math.max(0, Math.min(100, window.utilization)),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined,
    })
  }
  return found.length ? { plan: plan ?? undefined, windows: found, at: Date.now() } : null
}

/** What an agent sends back. Every event belongs to a run. */
export type AgentEvent = { runId: string; at: number } & (
  | { type: 'run.start'; agent: string; model?: string }
  /** The agent's own id for the conversation, to continue it next time. */
  | { type: 'run.session'; sessionId: string }
  | { type: 'run.end'; result: RunResult; error?: string }
  | { type: 'step.open'; stepId: string; body: StepBody }
  /** More streamed text for a step: a reply's or thought's `text`, a command's `output`. */
  | { type: 'step.stream'; stepId: string; field: StreamField; chunk: string }
  /** Details that arrived late (an exit code, the diff, the hit count). Same kind as opened. */
  | { type: 'step.update'; stepId: string; body: Partial<StepBody> & { kind: StepKind } }
  | { type: 'step.close'; stepId: string; state: Exclude<StepState, 'running'>; error?: string }
  | { type: 'request.open'; request: UserRequest }
  /** Answered (by the user, or settled by the agent itself). */
  | { type: 'request.close'; requestId: string; reply?: RequestReply }
  | { type: 'usage'; usage: Usage }
  /** The account's usage limits, as the agent reported them during the run. */
  | { type: 'limits'; limits: AgentLimits }
  /** The models the agent offers this account (kept on the agent key, not in the run). */
  | { type: 'models'; models: AgentModel[] }
  /** The slash commands the agent offers here (kept on the agent key, not in the run). */
  | { type: 'commands'; commands: AgentCommand[] }
  /** Something worth showing that isn't a step: rate limits, retries, warnings. */
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; text: string }
)

export type AgentEventType = AgentEvent['type']

// ── The run, from its events ──

export interface RunState {
  id: string
  /** Last daemon event folded into this snapshot. Older snapshots have no cursor. */
  seq?: number
  agent: string
  model?: string
  sessionId?: string
  status: 'running' | RunResult
  error?: string
  steps: Step[]
  /** Requests still waiting for the user, oldest first. */
  waiting: UserRequest[]
  usage?: Usage
  limits?: AgentLimits
  notices: { level: 'info' | 'warning' | 'error'; text: string; at: number }[]
  startedAt: number
  endedAt?: number
}

/** Output kept per step. Past this the start is dropped: a command's end matters most. */
export const MAX_STEP_OUTPUT = 64 * 1024
/** Notices kept per run (the newest). */
const MAX_NOTICES = 50

const keepTail = (text: string) => (text.length > MAX_STEP_OUTPUT ? `…\n${text.slice(text.length - MAX_STEP_OUTPUT)}` : text)

export const emptyRun = (id: string, at: number, agent = ''): RunState => ({
  id,
  agent,
  status: 'running',
  steps: [],
  waiting: [],
  notices: [],
  startedAt: at,
})

const withStep = (run: RunState, stepId: string, change: (step: Step) => Step): RunState => {
  const index = run.steps.findIndex((step) => step.id === stepId)
  if (index === -1) return run
  const steps = run.steps.slice()
  steps[index] = change(steps[index]!)
  return { ...run, steps }
}

/**
 * The run after one more event. Pure: the same events always give the same
 * run, wherever it's folded. Events for another run, or for steps it doesn't
 * know, change nothing.
 */
export const foldRun = (run: RunState | null, event: AgentEvent): RunState => {
  const current = run ?? emptyRun(event.runId, event.at)
  if (event.runId !== current.id) return current

  switch (event.type) {
    case 'run.start':
      return { ...current, agent: event.agent, model: event.model ?? current.model, startedAt: event.at }
    case 'run.session':
      return { ...current, sessionId: event.sessionId }
    case 'run.end': {
      // Whatever was still going stops with the run.
      const settled: StepState = event.result === 'done' ? 'ok' : 'failed'
      return {
        ...current,
        status: event.result,
        error: event.error,
        endedAt: event.at,
        waiting: [],
        steps: current.steps.map((step) => (step.state === 'running' ? { ...step, state: settled, endedAt: event.at } : step)),
      }
    }
    case 'step.open':
      if (current.steps.some((step) => step.id === event.stepId)) return current
      return { ...current, steps: [...current.steps, { ...event.body, id: event.stepId, state: 'running', startedAt: event.at }] }
    case 'step.stream':
      return withStep(current, event.stepId, (step) => {
        if (event.field === 'text' && (step.kind === 'reply' || step.kind === 'thought')) {
          return { ...step, text: step.text + event.chunk }
        }
        if (event.field === 'output' && (step.kind === 'shell' || step.kind === 'tool' || step.kind === 'delegate')) {
          return { ...step, output: keepTail(step.output + event.chunk) }
        }
        return step
      })
    case 'step.update':
      return withStep(current, event.stepId, (step) => {
        if (event.body.kind !== step.kind) return step
        const merged = { ...step, ...event.body } as Step
        return 'output' in merged && typeof merged.output === 'string' ? ({ ...merged, output: keepTail(merged.output) } as Step) : merged
      })
    case 'step.close':
      return withStep(current, event.stepId, (step) => ({ ...step, state: event.state, error: event.error, endedAt: event.at }))
    case 'request.open':
      if (current.waiting.some((request) => request.id === event.request.id)) return current
      return { ...current, waiting: [...current.waiting, event.request] }
    case 'request.close':
      return { ...current, waiting: current.waiting.filter((request) => request.id !== event.requestId) }
    case 'usage':
      return { ...current, usage: event.usage }
    case 'limits':
      return { ...current, limits: mergeLimits(current.limits, event.limits) }
    case 'models':
    case 'commands':
      return current
    case 'notice':
      return { ...current, notices: [...current.notices, { level: event.level, text: event.text, at: event.at }].slice(-MAX_NOTICES) }
  }
}

/** The run's answer: its last reply. */
export const finalReply = (run: RunState) => {
  for (let index = run.steps.length - 1; index >= 0; index--) {
    const step = run.steps[index]!
    if (step.kind === 'reply' && step.text.trim()) return step.text
  }
  return ''
}
