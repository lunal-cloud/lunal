import type {
  AccessMode,
  AgentCommand,
  AgentEvent,
  AgentEventEnvelope,
  AgentKind,
  AgentModel,
  PromptPart,
  RequestReply,
  SteerShown,
} from '@lunal/shared'
import { withLoginPath } from '../login-path.ts'
import { log } from '../log.ts'
import * as p from '../params.ts'
import { MethodError, type Rpc } from '../rpc.ts'
import { acpDriver } from './acp.ts'
import { claudeDriver } from './claude.ts'
import { codexDriver } from './codex.ts'
import { copilotDriver } from './copilot.ts'
import { cursorDriver } from './cursor.ts'
import { museDriver } from './muse.ts'
import { piDriver } from './pi.ts'
import type { Driver, DriverFactory, RunOutcome, StreamEvent } from './driver.ts'
import { checkLogin, expandHome, parseLogin, placeLogin } from './logins.ts'
import { opencodeDriver } from './opencode.ts'

/*
 * Runs coding agents for core. Each chat is a conversation with one agent,
 * whose process stays up between runs (closed after a while idle, then
 * resumed from its session id). Events are numbered per run and kept a while
 * after it ends, so core can catch up after the link drops: runs keep going
 * without it.
 *
 * What the user sends while a run works steers it: the agent takes it in at
 * its next step, or, if it can't, as the run's next turn once this one ends.
 * Either way it stays one run.
 */

/** Exported for driver tests. */
export const DRIVERS: Record<AgentKind, DriverFactory> = {
  'claude-code': claudeDriver,
  codex: codexDriver,
  opencode: opencodeDriver,
  // It starts no MCP servers in a folder it doesn't trust, and has nobody to ask: the sandbox is what's safe.
  gemini: acpDriver(['gemini', '--acp'], { env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' } }),
  // Over ACP, not its SDK: only there does it take messages mid-turn. Full access stays in its default mode,
  // with every ask allowed, so its questions to the user still come to us. Its MCP servers are connected before
  // the first prompt (else Lunal's tools are missing from it), and it names their tools to the model.
  qwen: acpDriver(['qwen', '--acp'], {
    env: { QWEN_CODE_LEGACY_MCP_BLOCKING: '1' },
    midTurnQueue: true,
    modes: { full: 'default', confirm: 'default', plan: 'plan' },
  }),
  copilot: copilotDriver,
  cursor: cursorDriver,
  // Goose and Kiro steer through their own methods, which they don't advertise. Goose's mode that asks first is
  // "approve" (it starts in "auto"), and it has none for planning.
  goose: acpDriver(['goose', 'acp'], { steer: 'goose', modes: { full: 'auto', confirm: 'approve', plan: 'approve' } }),
  // Kimi Code (the kimi-cli it replaced is retired), over ACP.
  kimi: acpDriver(['kimi', 'acp']),
  pi: piDriver,
  muse: museDriver,
  // Any agent from the ACP registry: core sends the command to run it.
  acp: (setup) => {
    const command = JSON.parse(setup.env.LUNAL_ACP_COMMAND ?? '[]') as string[]
    if (!command.length) throw new Error('No ACP agent command was given.')
    return acpDriver(command)(setup)
  },
  kiro: acpDriver(['kiro-cli', 'acp'], { steer: 'kiro' }),
}

const IDLE_CLOSE_MS = 30 * 60_000
/** How long a finished run's events stay for catching up. */
const KEEP_ENDED_MS = 10 * 60_000
/** How often a running agent's login file is checked for a refresh. */
const LOGIN_CHECK_MS = 30_000
/** Events about the account, not the run: they may come after its end. */
const ACCOUNT_EVENTS = new Set<StreamEvent['type']>(['limits', 'models', 'commands'])
const MAX_EVENTS_PER_RUN = 20_000
/** And after one was started ahead of a message. Core listens a little longer than this. */
const LOGIN_CHECKS_MS = [5_000, 15_000, 45_000]
const MAX_CHATS = 20
/** How long a discovery may take, a cold start included. */
const DISCOVER_TIMEOUT_MS = 90_000

/** A message sent while the run worked, for its next turn. */
interface Later {
  stepId: string
  parts: PromptPart[]
  order: number
}

interface Chat {
  agent: AgentKind
  cwd: string
  envKey: string
  driver: Driver
  runId: string | null
  idle: ReturnType<typeof setTimeout> | null
  /** The current run's emit, for its steers' steps. */
  emit: ((event: StreamEvent) => void) | null
  /** The run has decided to end: a steer now goes to a new run instead. */
  ending: boolean
  /** The user stopped the run: no more turns for it. */
  stopped: boolean
  /** A turn is running (not between turns, nor setting up). */
  turning: boolean
  /** The turn was stopped for a steer the agent couldn't take mid-turn: the run goes on with it. */
  restarting: boolean
  /** Steers the agent couldn't take mid-turn: the run's next turn. */
  later: Later[]
  /** Steers the running turn took that its agent hasn't shown it read: a turn cut short may not have got to them. */
  given: (Later & { read: boolean })[]
  /** Counts the run's steers, for those left over to go in the order they came. */
  steers: number
  /** Steers on their way to the agent: the run doesn't end before they land. */
  steering: Set<Promise<void>>
  /** The agent starting ahead of a message (agent.warm): whether it did. A run waits for it. */
  warming: Promise<boolean> | null
  /** What it reported meanwhile that the run has to pass on (its session, models). */
  early: StreamEvent[]
  /** A fresh driver for the same conversation, on the session core has for it now. */
  renew: () => Driver
}

interface RunLog {
  chatId: string
  seq: number
  events: AgentEventEnvelope[]
  ended: boolean
}

const chats = new Map<string, Chat>()
const runs = new Map<string, RunLog>()

const ACCESS: AccessMode[] = ['full', 'confirm', 'plan']

const promptParts = (raw: unknown): PromptPart[] => {
  if (!Array.isArray(raw) || !raw.length || raw.length > 50) throw new MethodError('invalid_params', 'The prompt needs 1–50 parts.')
  return raw.map((part) => {
    const item = p.object(part)
    if (item.kind === 'text') return { kind: 'text', text: p.string(item, 'text', 1_000_000) }
    if (item.kind === 'file') return { kind: 'file', path: p.string(item, 'path') }
    if (item.kind === 'image') return { kind: 'image', mime: p.string(item, 'mime', 100), base64: p.string(item, 'base64', 20_000_000) }
    throw new MethodError('invalid_params', 'Unknown prompt part.')
  })
}

const steerShown = (raw: unknown): SteerShown => {
  const shown = p.object(raw)
  const files = Array.isArray(shown.files)
    ? shown.files.slice(0, 20).map((file) => {
        const item = p.object(file)
        return {
          id: p.string(item, 'id', 100),
          name: p.string(item, 'name', 500),
          mime: p.string(item, 'mime', 200),
          size: Number(item.size) || 0,
        }
      })
    : undefined
  const quote = shown.slackContext === undefined ? undefined : p.object(shown.slackContext)
  const slackContext =
    quote && Array.isArray(quote.messages)
      ? {
          channelId: p.string(quote, 'channelId', 64),
          threadTs: p.string(quote, 'threadTs', 40),
          messages: quote.messages.slice(0, 12).map((entry) => {
            const message = p.object(entry)
            return {
              ts: p.string(message, 'ts', 40),
              text: p.string(message, 'text', 12_000),
              ...(typeof message.speaker === 'string' && { speaker: message.speaker.slice(0, 100) }),
            }
          }),
        }
      : undefined
  return {
    text: typeof shown.text === 'string' ? shown.text.slice(0, 1_000_000) : '',
    ...(files?.length && { files }),
    ...(slackContext && { slackContext }),
  }
}

/** The model, effort and access a prompt comes with. */
const promptPicks = (prompt: Record<string, unknown>) => {
  const access = String(prompt.access) as AccessMode
  if (!ACCESS.includes(access)) throw new MethodError('invalid_params', 'Unknown access mode.')
  return { model: p.optionalString(prompt, 'model', 200), effort: p.optionalString(prompt, 'effort', 40), access }
}

/** Steers left for the next turn, as its prompt: their parts in order. */
const joined = (steers: Later[]) => steers.sort((a, b) => a.order - b.order).flatMap((steer) => steer.parts)

/** What an agent says or keeps for itself; any other step is a tool at work. */
const TALK = new Set<string>(['reply', 'thought', 'todo', 'steer'])

const closeChat = (chatId: string) => {
  const chat = chats.get(chatId)
  if (!chat) return
  chats.delete(chatId)
  if (chat.idle) clearTimeout(chat.idle)
  const { driver } = chat
  driver.close()
  // Still starting: what comes up after this goes too.
  void chat.warming?.then(() => driver.close())
}

const restIdle = (chatId: string, chat: Chat) => {
  if (chat.idle) clearTimeout(chat.idle)
  chat.idle = setTimeout(() => {
    if (!chat.runId) closeChat(chatId)
  }, IDLE_CLOSE_MS)
}

/** Conversations being looked up or made, by chat: one at a time, as a message may come while its agent is being started ahead. */
const opening = new Map<string, Promise<unknown>>()
const inTurn = <T>(chatId: string, fn: () => Promise<T>): Promise<T> => {
  const job = (opening.get(chatId) ?? Promise.resolve()).catch(() => {}).then(fn)
  opening.set(chatId, job)
  void job
    .catch(() => {})
    .finally(() => {
      if (opening.get(chatId) === job) opening.delete(chatId)
    })
  return job
}

export const registerAgents = (rpc: Rpc) => {
  const record = (runId: string, log: RunLog, body: StreamEvent) => {
    // What's about the account (its limits, models, commands) is read once the run is over: it still goes.
    if (log.ended && !ACCOUNT_EVENTS.has(body.type)) return
    const event = { ...body, runId, at: Date.now() } as AgentEvent
    const envelope: AgentEventEnvelope = { chatId: log.chatId, seq: ++log.seq, event }
    log.events.push(envelope)
    if (log.events.length > MAX_EVENTS_PER_RUN) log.events.splice(0, log.events.length - MAX_EVENTS_PER_RUN)
    if (event.type === 'run.end') log.ended = true
    rpc.emit('agent.event', envelope)
  }

  /**
   * The chat's conversation, as a call's params have it: the one that's up, or
   * a new one where there's none or its agent, folder or keys are different.
   * With `runId` it's that run's from here on. Without, no other chat's agent
   * is closed to make room.
   */
  const converse = async (params: Record<string, unknown>, chatId: string, runId: string | null) => {
    const agent = p.string(params, 'agent', 40) as AgentKind
    if (!(agent in DRIVERS)) throw new MethodError('invalid_params', `Lunal can’t run "${agent}".`)
    const cwd = p.path(params, 'cwd')
    // A leading ~/ in a setting (a login's folder, say) is this user's home.
    const env = Object.fromEntries(Object.entries(p.env(params) ?? {}).map(([key, value]) => [key, expandHome(value)]))
    const login = parseLogin(params)
    const sessionId = p.optionalString(params, 'sessionId', 500)
    const history = p.optionalString(params, 'history', 200_000)
    // Found where it was installed: a login shell's PATH.
    await withLoginPath()

    const envKey = JSON.stringify(Object.entries(env).sort())
    let chat = chats.get(chatId)
    if (chat?.runId) throw new MethodError('busy', 'This chat is still running.')
    const reportLogin = (content: string) => login && rpc.emit('agent.login', { id: login.id, content })
    // A new login (pasted again, say) needs a fresh process to pick it up.
    if (login && (await placeLogin(login, reportLogin)) === 'written' && chat) {
      closeChat(chatId)
      chat = undefined
    }
    // A different agent, folder or keys: a fresh process.
    if (chat && (chat.agent !== agent || chat.cwd !== cwd || chat.envKey !== envKey)) {
      closeChat(chatId)
      chat = undefined
    }
    const renew = () => DRIVERS[agent]({ cwd, env, sessionId, history })
    if (chat) chat.renew = renew
    else {
      if (chats.size >= MAX_CHATS) {
        const idle = runId ? [...chats.entries()].find(([, item]) => !item.runId) : undefined
        if (!idle) throw new MethodError('too_many', 'Too many agents are running in this sandbox.')
        closeChat(idle[0])
      }
      chat = {
        agent,
        cwd,
        envKey,
        driver: renew(),
        runId: null,
        idle: null,
        emit: null,
        ending: false,
        stopped: false,
        turning: false,
        restarting: false,
        later: [],
        given: [],
        steers: 0,
        steering: new Set(),
        warming: null,
        early: [],
        renew,
      }
      chats.set(chatId, chat)
    }
    if (runId) {
      chat.runId = runId
      if (chat.idle) clearTimeout(chat.idle)
    }
    return { chat, agent, login, reportLogin }
  }

  rpc.on('agent.start', async (raw) => {
    const params = p.object(raw)
    const chatId = p.string(params, 'chatId', 100)
    const runId = p.string(params, 'runId', 100)
    const prompt = p.object(params.prompt)
    const { model, effort, access } = promptPicks(prompt)
    const parts = promptParts(prompt.parts)
    if (runs.has(runId)) throw new MethodError('exists', 'That run already started.')
    const { chat: current, agent, login, reportLogin } = await inTurn(chatId, () => converse(params, chatId, runId))
    const runLog: RunLog = { chatId, seq: 0, events: [], ended: false }
    runs.set(runId, runLog)
    /** Steps opened and not yet closed, by kind: a turn stopped for a steer closes those it left. */
    const open = new Map<string, string>()
    const emit = (event: StreamEvent) => {
      if (event.type === 'step.open') {
        // Its tools came back and it's on to something else: it has read what was sent before they did.
        if (event.body.kind !== 'steer') current.given = current.given.filter((steer) => !steer.read)
        open.set(event.stepId, event.body.kind)
      } else if (event.type === 'step.close') {
        const tool = !TALK.has(open.get(event.stepId) ?? 'steer')
        open.delete(event.stepId)
        if (tool && [...open.values()].every((kind) => TALK.has(kind))) for (const steer of current.given) steer.read = true
      }
      record(runId, runLog, event)
    }
    current.emit = emit
    current.ending = false
    current.stopped = false
    current.restarting = false
    current.later = []
    current.given = []
    current.steers = 0
    emit({ type: 'run.start', agent, model })
    for (const event of current.early.splice(0)) emit(event)
    // The agent may refresh its login mid-run: each change goes back to core before the run ends.
    const watchLogin = login ? setInterval(() => void checkLogin(login, reportLogin), LOGIN_CHECK_MS) : null

    /** The prompt's turn, then one more for any steers the agent couldn't take during it, until none are left. */
    const turn = async (turnParts: PromptPart[]) => {
      current.turning = true
      try {
        return await current.driver.run({ runId, parts: turnParts, model, effort, access, emit })
      } finally {
        current.turning = false
      }
    }
    /** The steers left for a turn, as its parts: it has them now. */
    const leftOver = () => {
      const next = current.later.splice(0)
      for (const { stepId } of next) if (open.has(stepId)) emit({ type: 'step.close', stepId, state: 'ok' })
      return joined(next)
    }
    const turns = async (): Promise<RunOutcome> => {
      if (current.warming) {
        // Being started for this message: up in a moment, or it couldn't be, and this one is.
        const up = await current.warming
        current.warming = null
        if (!up) {
          current.driver.close()
          current.driver = current.renew()
        }
        if (current.stopped) {
          current.ending = true
          return { result: 'stopped' }
        }
        // Sent while it started: it goes with the message.
        while (current.steering.size) await Promise.all(current.steering)
      }
      let outcome = await turn([...parts, ...leftOver()])
      for (;;) {
        // Steers still on their way land first: taken in, or left for the next turn.
        while (current.steering.size) await Promise.all(current.steering)
        // Stopped for a steer (not by the user): its tools cut off stop there (its plan just closes), and the run goes on.
        if (current.restarting && outcome.result === 'stopped' && !current.stopped) {
          for (const [stepId, kind] of [...open]) {
            if (kind !== 'steer') emit({ type: 'step.close', stepId, state: kind === 'todo' ? 'ok' : 'failed' })
          }
          outcome = { result: 'done' }
          current.later.push(...current.given)
        }
        current.given = []
        current.restarting = false
        if (outcome.result !== 'done' || current.stopped || !current.later.length) break
        outcome = await turn(leftOver())
      }
      current.ending = true
      return outcome
    }

    void turns()
      .catch((error: unknown) => {
        current.ending = true
        return { result: 'failed' as const, error: error instanceof Error ? error.message : String(error) }
      })
      .then(async (outcome) => {
        if (watchLogin) clearInterval(watchLogin)
        if (login) await checkLogin(login, reportLogin).catch(() => {})
        emit({ type: 'run.end', result: outcome.result, error: outcome.error })
        current.runId = null
        current.emit = null
        current.later = []
        restIdle(chatId, current)
        setTimeout(() => runs.delete(runId), KEEP_ENDED_MS)
      })
      .catch((error: unknown) => log.error('agent run', { runId, error: String(error) }))
    return { started: true as const }
  })

  rpc.on('agent.warm', async (raw) => {
    const params = p.object(raw)
    const chatId = p.string(params, 'chatId', 100)
    const picks = promptPicks(p.object(params.prompt))
    return inTurn(chatId, async () => {
      if (chats.get(chatId)?.runId) return { warming: false }
      const { chat, login, reportLogin } = await converse(params, chatId, null)
      restIdle(chatId, chat)
      if (!chat.driver.warm) return { warming: false }
      if (chat.warming) return { warming: true }
      const emit = (event: StreamEvent) => {
        if (chat.emit) chat.emit(event)
        else if (event.type === 'run.session' || ACCOUNT_EVENTS.has(event.type)) chat.early.push(event)
      }
      chat.warming = chat.driver.warm({ ...picks, emit }).then(
        () => true,
        (error: unknown) => {
          log.warn('agent warm', { chatId, error: error instanceof Error ? error.message : String(error) })
          return false
        },
      )
      void chat.warming.then((up) => {
        // A run that came meanwhile sees to it.
        if (chat.runId) return
        chat.warming = null
        if (!up && chats.get(chatId) === chat) closeChat(chatId)
      })
      // Starting may refresh its login, and no run may come to report that: core's copy would be dead.
      if (login) for (const ms of LOGIN_CHECKS_MS) setTimeout(() => void checkLogin(login, reportLogin).catch(() => {}), ms)
      return { warming: true }
    })
  })

  /*
   * The agent's models and commands for this account, before any task: it
   * starts without a prompt, answers, and goes. Its own process, apart from
   * every chat's, so a discovery never disturbs a run.
   */
  rpc.on('agent.discover', async (raw) => {
    const params = p.object(raw)
    const agent = p.string(params, 'agent', 40) as AgentKind
    if (!(agent in DRIVERS)) throw new MethodError('invalid_params', `Lunal can’t run "${agent}".`)
    const cwd = p.path(params, 'cwd')
    const env = Object.fromEntries(Object.entries(p.env(params) ?? {}).map(([key, value]) => [key, expandHome(value)]))
    const login = parseLogin(params)
    await withLoginPath()
    const reportLogin = (content: string) => login && rpc.emit('agent.login', { id: login.id, content })
    if (login) await placeLogin(login, reportLogin)
    const driver = DRIVERS[agent]({ cwd, env })
    if (!driver.discover) {
      driver.close()
      throw new MethodError('unsupported', `${agent} can’t list its models before it runs.`)
    }
    let models: AgentModel[] = []
    let commands: AgentCommand[] = []
    try {
      const listed = driver.discover((event) => {
        if (event.type === 'models') models = event.models
        else if (event.type === 'commands') commands = event.commands
      })
      const timedOut = Bun.sleep(DISCOVER_TIMEOUT_MS).then(() => {
        throw new MethodError('timeout', `${agent} didn’t list its models in time.`)
      })
      await Promise.race([listed, timedOut])
    } finally {
      driver.close()
      // Signing in may have refreshed the login: core keeps the new one.
      if (login) await checkLogin(login, reportLogin).catch(() => {})
    }
    return { models: models.slice(0, 500), commands: commands.slice(0, 500) }
  })

  rpc.on('agent.replay', async (raw) => {
    const params = p.object(raw)
    const runLog = runs.get(p.string(params, 'runId', 100))
    if (!runLog) throw new MethodError('not_found', 'That run isn’t here (finished long ago, or the sandbox restarted).')
    const after = typeof params.after === 'number' ? params.after : 0
    return { events: runLog.events.filter((item) => item.seq > after), ended: runLog.ended }
  })

  rpc.on('agent.steer', async (raw) => {
    const params = p.object(raw)
    const chat = chats.get(p.string(params, 'chatId', 100))
    const input = p.object(params.input)
    const steerId = p.string(input, 'steerId', 100)
    const parts = promptParts(input.parts)
    const shown = steerShown(input.shown)
    const emit = chat?.emit
    if (!chat?.runId || input.runId !== chat.runId || chat.ending || !emit) return { taken: false }
    const stepId = `steer-${steerId}`
    emit({ type: 'step.open', stepId, body: { kind: 'steer', ...shown } })
    const driver = chat.driver
    const steer = { stepId, parts, order: ++chat.steers }
    const give = async () => {
      if (input.now !== true) return driver.steer ? driver.steer(parts) : false
      return driver.interject ? driver.interject(parts) : 'restart'
    }
    const landing = (async () => {
      const taken = await give().catch(() => false)
      if (taken === true) {
        if (!driver.interject) chat.given.push({ ...steer, read: false })
        return emit({ type: 'step.close', stepId, state: 'ok' })
      }
      chat.later.push(steer)
      // The agent can't take it mid-turn, or isn't to finish it: its turn stops now, and this starts the next (once is enough).
      if (taken === 'restart' && chat.turning && !chat.stopped && !chat.restarting) {
        chat.restarting = true
        driver.stop()
      }
    })()
    chat.steering.add(landing)
    void landing.finally(() => chat.steering.delete(landing))
    return { taken: true }
  })

  rpc.on('agent.reply', async (raw) => {
    const params = p.object(raw)
    const chat = chats.get(p.string(params, 'chatId', 100))
    const runId = p.string(params, 'runId', 100)
    if (!chat?.runId || chat.runId !== runId || chat.ending || chat.stopped) return { accepted: false }
    const requestId = p.string(params, 'requestId', 500)
    return { accepted: chat.driver.reply(requestId, p.object(params.reply) as RequestReply) }
  })

  rpc.on('agent.close', async (raw) => {
    closeChat(p.string(p.object(raw), 'chatId', 100))
    return null
  })

  rpc.onNotify('agent.input', (raw) => {
    const params = p.object(raw)
    const chat = chats.get(p.string(params, 'chatId', 100))
    const input = p.object(params.input)
    if (!chat?.runId || input.runId !== chat.runId) return
    if (input.type === 'stop') {
      chat.stopped = true
      chat.driver.stop()
    } else if (input.type === 'reply') chat.driver.reply(p.string(input, 'requestId', 500), p.object(input.reply) as RequestReply)
  })
}
