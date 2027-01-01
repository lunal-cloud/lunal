import type { AccessMode, AgentEvent, PromptPart, RequestReply, RunResult, UserRequest } from '@lunal/shared'

/*
 * What every agent driver is: one conversation with one agent, kept open
 * between runs. The manager (index.ts) starts runs on it and forwards stops
 * and replies; the driver speaks the agent's own protocol and reports in the
 * agent stream.
 */

type WithoutStamp<T> = T extends unknown ? Omit<T, 'runId' | 'at'> : never
/** An event as a driver reports it; the manager stamps the run and time. */
export type StreamEvent = WithoutStamp<AgentEvent>
export type Emit = (event: StreamEvent) => void

export interface RunRequest {
  runId: string
  parts: PromptPart[]
  model?: string
  effort?: string
  access: AccessMode
  emit: Emit
}

export interface RunOutcome {
  result: RunResult
  error?: string
}

export interface Driver {
  /**
   * Runs one prompt to its end. Never throws: failures come back as the
   * outcome. Nothing the user isn't waiting for holds it up (see `afterwards`).
   */
  run(request: RunRequest): Promise<RunOutcome>
  /**
   * Starts the agent and opens its session, for the prompt that's coming to
   * find it up. Never called while a run is on, and a run waits for it. May
   * throw: the run then starts a fresh one. Called again, it does what's missing.
   */
  warm?(request: Omit<RunRequest, 'runId' | 'parts'>): Promise<void>
  /**
   * Gives the turn that's running more from the user, for the agent to take in
   * at its next step. True once the agent has it; false when it can't take it
   * now (no turn running, or the turn is ending): the manager sends it as the
   * run's next turn instead. 'restart' when the agent can't take anything
   * mid-turn: the manager stops the turn (not the run) and sends it as the next
   * turn at once. Never throws.
   */
  steer?(parts: PromptPart[]): Promise<boolean | 'restart'>
  /**
   * Cuts short what the running turn is doing and has it go on with this,
   * keeping what it was sent before and hasn't read. False when no turn is
   * running. Without it, the turn is stopped and this starts the next.
   */
  interject?(parts: PromptPart[]): Promise<boolean>
  /** Stops the current run as soon as the agent can. */
  stop(): void
  /** Answers a request the current run made. */
  reply(requestId: string, reply: RequestReply): boolean
  /** Ends the conversation: the agent's process goes. */
  close(): void
  /**
   * Starts the agent without sending anything and reports the models and
   * commands it offers (as `models` and `commands` events). For agents whose
   * list depends on the account (a subscription), read before the first task.
   */
  discover?(emit: Emit): Promise<void>
}

export interface DriverSetup {
  cwd: string
  env: Record<string, string>
  /** The agent's session to continue, from an earlier conversation. */
  sessionId?: string
  /** The conversation so far, as text: for the first prompt when `sessionId` couldn't be loaded. */
  history?: string
}

/** The first prompt's preamble when the agent couldn't load its session. */
export const historyPreamble = (history: string) =>
  [
    'This conversation was moved to a new machine and your earlier session could not be reloaded.',
    'Here is the conversation so far, for context. Continue from it; the files are as they were.',
    '',
    '<conversation>',
    history,
    '</conversation>',
    '',
    'The new message:',
    '',
  ].join('\n')

export type DriverFactory = (setup: DriverSetup) => Driver

/** How long `discover` waits on a cold agent for its lists. */
export const DISCOVER_WAIT_MS = 30_000

/**
 * The requests a run is waiting on. A driver asks with `ask` and awaits the
 * reply; stopping the run (or the conversation ending) settles every one as
 * `fallback` gives it.
 */
export class Requests {
  private waiting = new Map<string, { resolve: (reply: RequestReply | null) => void }>()

  constructor(private emit: () => Emit) {}

  /** Whether the run is waiting on the user. */
  get open() {
    return this.waiting.size > 0
  }

  ask(request: UserRequest): Promise<RequestReply | null> {
    return new Promise((resolve) => {
      this.waiting.set(request.id, { resolve })
      this.emit()({ type: 'request.open', request })
    })
  }

  answer(requestId: string, reply: RequestReply) {
    const entry = this.waiting.get(requestId)
    if (!entry) return false
    this.waiting.delete(requestId)
    this.emit()({ type: 'request.close', requestId, reply })
    entry.resolve(reply)
    return true
  }

  /** Settles everything still open with no reply (the run stopped). */
  drop() {
    for (const [requestId, entry] of this.waiting) {
      this.emit()({ type: 'request.close', requestId })
      entry.resolve(null)
    }
    this.waiting.clear()
  }
}

/** Text of a prompt's parts, files named inline. */
export const promptText = (parts: PromptPart[]) =>
  parts
    .map((part) => (part.kind === 'text' ? part.text : part.kind === 'file' ? `@${part.path}` : ''))
    .filter(Boolean)
    .join('\n\n')

/**
 * What's read once a turn is over (the account's limits, its models): the turn
 * has ended for the user, so its end doesn't wait for them, and they never fail it.
 * They're reported on the turn's `emit` when they come, after its end.
 */
export const afterwards = (...reads: Promise<unknown>[]) => void Promise.allSettled(reads)

/** A short message for something thrown. */
export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000)

/** The last lines a process wrote to stderr, kept for when it dies. */
export class StderrTail {
  private text = ''
  push(chunk: string) {
    this.text = (this.text + chunk).slice(-4000)
  }
  get last() {
    return this.text.trim().split('\n').slice(-6).join('\n')
  }
}
