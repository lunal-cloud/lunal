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
const MAX_EVENTS_PER_RUN = 20_000
const MAX_CHATS = 20
/** How long a discovery may take, a cold start included. */
const DISCOVER_TIMEOUT_MS = 90_000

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
  later: { stepId: string; parts: PromptPart[] }[]
  /** Steers on their way to the agent: the run doesn't end before they land. */
  steering: Set<Promise<void>>
}

interface RunLog {
  chatId: string
  seq: number
  events: AgentEventEnvelope[]
  ended: boolean
}

const chats = new Map<string, Chat>()
const runs = new Map<string, RunLog>()
/** Chats being started: claimed before the first await, so two starts on one chat can't overlap. */
const startingChats = new Set<string>()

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
  return { text: typeof shown.text === 'string' ? shown.text.slice(0, 1_000_000) : '', ...(files?.length && { files }) }
}

/** Steers left for the next turn, as its prompt: their parts in order. */
const joined = (steers: { parts: PromptPart[] }[]) => steers.flatMap((steer) => steer.parts)

const closeChat = (chatId: string) => {
  const chat = chats.get(chatId)
  if (!chat) return
  chats.delete(chatId)
  if (chat.idle) clearTimeout(chat.idle)
  chat.driver.close()
}

const restIdle = (chatId: string, chat: Chat) => {
  if (chat.idle) clearTimeout(chat.idle)
  chat.idle = setTimeout(() => {
    // Only the chat this timer belongs to: a new chat may have taken its place.
    if (!chat.runId && chats.get(chatId) === chat) closeChat(chatId)
  }, IDLE_CLOSE_MS)
}

export const registerAgents = (rpc: Rpc) => {
  const record = (runId: string, log: RunLog, body: StreamEvent) => {
    if (log.ended) return
    const event = { ...body, runId, at: Date.now() } as AgentEvent
    const envelope: AgentEventEnvelope = { chatId: log.chatId, seq: ++log.seq, event }
    log.events.push(envelope)
    if (log.events.length > MAX_EVENTS_PER_RUN) log.events.splice(0, log.events.length - MAX_EVENTS_PER_RUN)
    if (event.type === 'run.end') log.ended = true
    rpc.emit('agent.event', envelope)
  }

  rpc.on('agent.start', async (raw) => {
    const params = p.object(raw)
    const chatId = p.string(params, 'chatId', 100)
    const runId = p.string(params, 'runId', 100)
    const agent = p.string(params, 'agent', 40) as AgentKind
    if (!(agent in DRIVERS)) throw new MethodError('invalid_params', `Lunal can’t run "${agent}".`)
    const cwd = p.path(params, 'cwd')
    // A leading ~/ in a setting (a login's folder, say) is this user's home.
    const env = Object.fromEntries(Object.entries(p.env(params) ?? {}).map(([key, value]) => [key, expandHome(value)]))
    const login = parseLogin(params)
    const sessionId = p.optionalString(params, 'sessionId', 500)
    const history = p.optionalString(params, 'history', 200_000)
    const prompt = p.object(params.prompt)
    const access = String(prompt.access) as AccessMode
    if (!ACCESS.includes(access)) throw new MethodError('invalid_params', 'Unknown access mode.')
    const parts = promptParts(prompt.parts)
    const model = p.optionalString(prompt, 'model', 200)
    const effort = p.optionalString(prompt, 'effort', 40)
    // Claim the run and the chat before the first await: two starts on one run or chat can't overlap.
    if (runs.has(runId)) throw new MethodError('exists', 'That run already started.')
    if (startingChats.has(chatId)) throw new MethodError('busy', 'This chat is still running.')
    const runLog: RunLog = { chatId, seq: 0, events: [], ended: false }
    runs.set(runId, runLog)
    startingChats.add(chatId)
    try {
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
      if (!chat) {
        if (chats.size >= MAX_CHATS) {
          const idle = [...chats.entries()].find(([, item]) => !item.runId)
          if (!idle) throw new MethodError('too_many', 'Too many agents are running in this sandbox.')
          closeChat(idle[0])
        }
        chat = {
          agent,
          cwd,
          envKey,
          driver: DRIVERS[agent]({ cwd, env, sessionId, history }),
          runId: null,
          idle: null,
          emit: null,
          ending: false,
          stopped: false,
          turning: false,
          restarting: false,
          later: [],
          steering: new Set(),
        }
        chats.set(chatId, chat)
      }

      const current = chat
      current.runId = runId
      // The chat is claimed now: its runId guards it from here.
      startingChats.delete(chatId)
      if (current.idle) clearTimeout(current.idle)
      /** Steps opened and not yet closed, by kind: a turn stopped for a steer closes those it left. */
      const open = new Map<string, string>()
      const emit = (event: StreamEvent) => {
        if (event.type === 'step.open') open.set(event.stepId, event.body.kind)
        else if (event.type === 'step.close') open.delete(event.stepId)
        record(runId, runLog, event)
      }
      current.emit = emit
      current.ending = false
      current.stopped = false
      current.restarting = false
      current.later = []
      emit({ type: 'run.start', agent, model })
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
      const turns = async (): Promise<RunOutcome> => {
        let outcome = await turn(parts)
        for (;;) {
          // Steers still on their way land first: taken in, or left for the next turn.
          while (current.steering.size) await Promise.all(current.steering)
          // Stopped for a steer (not by the user): its tools cut off stop there (its plan just closes), and the run goes on.
          if (current.restarting && outcome.result === 'stopped' && !current.stopped) {
            for (const [stepId, kind] of [...open]) {
              if (kind !== 'steer') emit({ type: 'step.close', stepId, state: kind === 'todo' ? 'ok' : 'failed' })
            }
            outcome = { result: 'done' }
          }
          current.restarting = false
          if (outcome.result !== 'done' || current.stopped || !current.later.length) break
          const next = current.later.splice(0)
          for (const steer of next) emit({ type: 'step.close', stepId: steer.stepId, state: 'ok' })
          outcome = await turn(joined(next))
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
    } catch (error) {
      // The claim is given back: a start that failed leaves no run or chat behind.
      runs.delete(runId)
      startingChats.delete(chatId)
      throw error
    }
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
    const landing = (async () => {
      const taken = driver.steer ? await driver.steer(parts).catch(() => false) : false
      if (taken === true) return emit({ type: 'step.close', stepId, state: 'ok' })
      chat.later.push({ stepId, parts })
      // The agent can't take it mid-turn: its turn stops now, and this starts the next (once is enough).
      if (taken === 'restart' && chat.turning && !chat.stopped && !chat.restarting) {
        chat.restarting = true
        driver.stop()
      }
    })()
    chat.steering.add(landing)
    void landing.finally(() => chat.steering.delete(landing))
    return { taken: true }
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
