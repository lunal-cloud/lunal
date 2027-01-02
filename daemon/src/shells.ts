import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { isServerCommand, type TerminalInfo, type TerminalPlace, type TerminalState } from '@lunal/shared'
import type { Subprocess } from 'bun'
import { MethodError } from './rpc.ts'
import type { ShellHost } from './shell-host.ts'
import { ShellScreen } from './shell-screen.ts'
import { WINDOWS } from './windows.ts'

/*
 * Interactive shells, each in its own PTY (Bun's built-in, no native add-on),
 * with its screen kept in step (shell-screen.ts). This knows nothing of core or
 * browsers: terminal.ts carries its events to them.
 *
 * Each bash shell notes its folder and the command it's running in two small
 * files, so `list` can say what each was doing: core saves that with a task's
 * work, and a new sandbox opens the same terminals again (their output shown
 * above, the command run again or typed ready) through `open`'s `history` and `run`.
 */

const MAX_TERMINALS = 10
/** Output `list` gives with each shell, at most. */
const LIST_HISTORY_BYTES = 64 * 1024
/** How long a `run` waits for its `waitFor` file to go (dependencies installing). */
const WAIT_FOR_MAX_MS = 20 * 60_000
/**
 * Output goes out at once after a quiet spell (a keystroke's echo waits for
 * nothing), then at most this often while it streams: one message instead of
 * hundreds, as VS Code's terminal does.
 */
const FLUSH_MS = 5
/** …or straight away once this much is waiting. */
const MAX_BATCH_BYTES = 64 * 1024
/** How often it's looked whether a command is at work. */
const BUSY_EVERY_MS = 60_000
/** One that has printed nothing for this long isn't, as far as anyone can tell (an editor, an agent waiting for an answer). */
const SILENT_MS = 10 * 60_000
/** One nobody has typed in for this long doesn't count: left behind, it would keep its sandbox up for good. */
const BUSY_MAX_MS = 2 * 60 * 60_000
/** Browsers whose last keystrokes are remembered, per shell. */
const MAX_TYPISTS = 16

export interface OpenShell {
  id: string
  cols: number
  rows: number
  cwd?: string
  env?: Record<string, string>
  kind: string | null
  /** Output shown above the new shell's (a terminal brought back from a saved sandbox). */
  history?: Uint8Array
  run?: string
  enter: boolean
  waitFor?: string
  /** Only if it never was: a start script's shell, closed on purpose, stays closed. */
  once: boolean
}

/** What a browser asks when it comes to a shell. */
export interface SyncShell {
  /** The size it shows it at. */
  size?: { cols: number; rows: number }
  /** What it has already. */
  have?: TerminalPlace
  /** Its name, to say what the shell last got from it. */
  client?: string
  /** Only where the shell is: what it needs comes another way. */
  placeOnly?: boolean
}

export interface ShellEvents {
  /** Printed by the shell, from byte `at` on. */
  output(id: string, data: Uint8Array, at: number): void
  /** The answer to `sync`, in its place among the output: all before it is in it, all after follows. Null: no such shell. */
  screen(id: string, tag: string, state: (TerminalState & { data: Uint8Array }) | null): void
  exit(id: string, code: number | null): void
  /** A command someone started is at work in some shell: said about once a minute while it is. */
  busy(): void
}

/** Whether a command is at work that its sandbox should stay up for: a build or a test run, not a server left running. */
export const isAtWork = (
  { kind, command, typedAt, printedAt }: { kind: string | null; command: string | null; typedAt: number; printedAt: number },
  now = Date.now(),
) =>
  kind !== 'start' &&
  !!command &&
  !isServerCommand(command) &&
  now - typedAt < BUSY_MAX_MS &&
  now - Math.max(typedAt, printedAt) < SILENT_MS

interface Session {
  proc: Subprocess
  terminal: Bun.Terminal
  screen: ShellScreen
  /** When it last printed something. */
  printedAt: number
  /** When someone, or an agent, last typed in it. */
  typedAt: number
  /** What core opened it as ('start' for an environment's start script), if anything. */
  kind: string | null
  /** The last keystrokes each browser had numbered that got here. */
  typed: Map<string, number>
  /** Printed, and not sent on yet. */
  waiting: Uint8Array[]
  waitingBytes: number
  timer: ReturnType<typeof setTimeout> | null
  sentAt: number
}

/**
 * Bash setup for our shells: everything a login shell loads, then the
 * terminal title kept up to date like a real terminal's tab: the folder at
 * the prompt, the command while one runs. Apps that set their own title
 * (editors, agents) still do.
 */
const BASHRC = [
  '[ -r /etc/profile ] && . /etc/profile',
  // A login shell's profile, which usually loads ~/.bashrc itself; else ~/.bashrc.
  'if [ -r ~/.bash_profile ]; then . ~/.bash_profile',
  'elif [ -r ~/.bash_login ]; then . ~/.bash_login',
  'elif [ -r ~/.profile ]; then . ~/.profile',
  'elif [ -r ~/.bashrc ]; then . ~/.bashrc',
  'fi',
  `__lunal_title() { printf '\\033]0;%s\\007' "$1"; }`,
  '__lunal_at_prompt=',
  // Where core reads what the shell is doing: its folder (at each prompt) and the command running, if any.
  '__lunal_note() { [ -n "$LUNAL_TERMINAL_STATE" ] && printf %s "$2" > "$LUNAL_TERMINAL_STATE.$1" 2>/dev/null; return 0; }',
  // The folder, with the home folder as ~ (spelled out: bash versions differ on ${PWD/#$HOME/~}).
  '__lunal_prompt() {',
  '  case "$PWD" in "$HOME" | "$HOME"/*) __lunal_title "~${PWD#"$HOME"}" ;; *) __lunal_title "$PWD" ;; esac',
  '  __lunal_note cwd "$PWD"',
  '  __lunal_note cmd ""',
  '  __lunal_at_prompt=1',
  '}',
  // Only the first command after a prompt: not completions, nor the prompt's own hooks.
  '__lunal_command() {',
  '  [ -n "$__lunal_at_prompt" ] && [ -z "$COMP_LINE" ] || return 0',
  '  case "$BASH_COMMAND" in __lunal_*) return 0 ;; esac',
  '  __lunal_at_prompt=',
  '  __lunal_title "${BASH_COMMAND:0:80}"',
  // The whole line typed (BASH_COMMAND is only its first part), from history; numbers stripped.
  '  local line; line=$(HISTTIMEFORMAT= builtin history 1 2>/dev/null)',
  '  line="${line#"${line%%[![:space:][:digit:]]*}"}"',
  '  __lunal_note cmd "${line:-$BASH_COMMAND}"',
  '}',
  "trap '__lunal_command' DEBUG",
  'PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND; }__lunal_prompt"',
  '',
].join('\n')

/** Written once, where every shell can read it. */
let bashrc: string | null = null
const bashrcPath = () => {
  if (bashrc) return bashrc
  const dir = join(tmpdir(), 'lunal-daemon')
  mkdirSync(dir, { recursive: true })
  bashrc = join(dir, 'bashrc')
  writeFileSync(bashrc, BASHRC, { mode: 0o644 })
  return bashrc
}

const shellCommand = () => (Bun.which('bash') ? ['bash', '--rcfile', bashrcPath(), '-i'] : ['sh', '-l'])

/** Where a shell's folder and command are noted: `<this>.cwd`, `<this>.cmd`. */
const statePath = (id: string) => {
  const dir = join(tmpdir(), 'lunal-daemon', 'terminals')
  mkdirSync(dir, { recursive: true })
  return join(dir, id.replace(/[^\w-]/g, '_'))
}

const readNote = (id: string, which: 'cwd' | 'cmd') => {
  try {
    return readFileSync(`${statePath(id)}.${which}`, 'utf8').trim() || null
  } catch {
    return null
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How long a shell must be quiet to count as done answering, and the longest to wait for that. */
const QUIET_MS = 400
const ANSWER_MAX_MS = 3_000

export class Shells implements ShellHost {
  private readonly sessions = new Map<string, Session>()
  /** Every id ever opened here. */
  private readonly opened = new Set<string>()

  constructor(private readonly events: ShellEvents) {
    setInterval(() => {
      const busy = [...this.sessions].some(([id, session]) => isAtWork({ ...session, command: readNote(id, 'cmd') }))
      if (busy) this.events.busy()
    }, BUSY_EVERY_MS).unref()
  }

  async open(params: OpenShell): Promise<{ pid: number | null; skipped?: boolean }> {
    const { id, cols, rows, run } = params
    if (params.once && this.opened.has(id)) return { pid: null, skipped: true }
    if (this.sessions.has(id)) throw new MethodError('exists', 'A terminal with that id is already open.')
    if (this.sessions.size >= MAX_TERMINALS) throw new MethodError('too_many', `Up to ${MAX_TERMINALS} terminals at once.`)

    const state = statePath(id)
    for (const which of ['cwd', 'cmd']) writeFileSync(`${state}.${which}`, '')
    const screen = new ShellScreen(cols, rows)
    if (params.history?.length) screen.print(params.history)
    let proc: Subprocess
    try {
      proc = Bun.spawn(shellCommand(), {
        // A folder that isn't there (any more) would stop the shell starting.
        cwd: params.cwd && existsSync(params.cwd) ? params.cwd : homedir(),
        env: { ...process.env, ...params.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LUNAL_TERMINAL_STATE: state },
        terminal: {
          cols,
          rows,
          name: 'xterm-256color',
          data: (_terminal, data) => this.printed(id, screen, new Uint8Array(data)),
        },
      })
    } catch (error) {
      screen.dispose()
      throw error
    }
    this.opened.add(id)
    this.sessions.set(id, {
      proc,
      terminal: proc.terminal!,
      screen,
      printedAt: 0,
      typedAt: 0,
      kind: params.kind,
      typed: new Map(),
      waiting: [],
      waitingBytes: 0,
      timer: null,
      sentAt: 0,
    })
    if (run) void this.typeWhenReady(id, run, params.enter, params.waitFor)
    void proc.exited.then((code) => {
      // Closed by us is no news.
      const session = this.sessions.get(id)
      if (session?.proc !== proc) return
      // Its last words first.
      this.flush(id, session)
      this.forget(id, session)
      proc.terminal?.close()
      this.events.exit(id, code)
    })
    return { pid: proc.pid }
  }

  close(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    this.forget(id, session)
    // Windows has no hang-up signal.
    session.proc.kill(WINDOWS ? 'SIGTERM' : 'SIGHUP')
    session.terminal.close()
  }

  closeAll() {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }

  /**
   * Keystrokes. Numbered ones (`n`, per browser) go in once: a browser sends
   * again what it can't tell arrived, maybe by another way.
   */
  input(id: string, data: string, from?: { client: string; n: number }) {
    const session = this.sessions.get(id)
    if (!session) return
    if (from) {
      const { typed } = session
      if (from.n <= (typed.get(from.client) ?? 0)) return
      // Newest last, so the one gone longest is forgotten first.
      typed.delete(from.client)
      typed.set(from.client, from.n)
      if (typed.size > MAX_TYPISTS) typed.delete(typed.keys().next().value!)
    }
    session.typedAt = Date.now()
    session.terminal.write(data)
  }

  resize(id: string, cols: number, rows: number) {
    const session = this.sessions.get(id)
    if (!session || (session.screen.cols === cols && session.screen.rows === rows)) return
    // What was printed for the old size goes out as such.
    this.flush(id, session)
    session.screen.resize(cols, rows)
    session.terminal.resize(cols, rows)
  }

  /** Brings a browser up to date, through `events.screen`. */
  sync(id: string, tag: string, { size, have, client, placeOnly }: SyncShell) {
    const session = this.sessions.get(id)
    if (!session) return this.events.screen(id, tag, null)
    this.flush(id, session)
    const { screen } = session
    const { cols, rows } = size ?? screen
    const missed = placeOnly ? new Uint8Array() : have ? screen.since(have, cols, rows) : null
    this.resize(id, cols, rows)
    const at = missed && !placeOnly ? have!.at : screen.at
    this.events.screen(id, tag, {
      stream: screen.stream,
      at,
      reset: !missed,
      cols,
      rows,
      typed: (client && session.typed.get(client)) || 0,
      data: missed ?? screen.save(),
    })
  }

  /** What each shell is doing, oldest first; with `history`, what it last showed. */
  async list(history = false): Promise<TerminalInfo[]> {
    return [...this.sessions].map(([id, { kind, screen }]) => ({
      id,
      kind,
      cwd: readNote(id, 'cwd'),
      command: readNote(id, 'cmd'),
      ...(history && { history: Buffer.from(screen.history(LIST_HISTORY_BYTES)).toString('base64') }),
    }))
  }

  /** The last `lines` lines a shell shows, as text. Null when there's no such shell. */
  async text(id: string, lines: number) {
    return this.sessions.get(id)?.screen.text(lines) ?? null
  }

  /** Types into a shell, then waits for its answer to settle. False when there's no such shell. */
  async typeAndWait(id: string, data: string) {
    const session = this.sessions.get(id)
    if (!session) return false
    const typedAt = (session.typedAt = Date.now())
    session.terminal.write(data)
    do await sleep(50)
    while (Date.now() - Math.max(typedAt, session.printedAt) < QUIET_MS && Date.now() - typedAt < ANSWER_MAX_MS)
    return true
  }

  private printed(id: string, screen: ShellScreen, chunk: Uint8Array) {
    screen.print(chunk)
    const session = this.sessions.get(id)
    if (session?.screen !== screen) return
    session.printedAt = Date.now()
    session.waiting.push(chunk)
    session.waitingBytes += chunk.length
    if (session.waitingBytes >= MAX_BATCH_BYTES) return this.flush(id, session)
    if (session.timer) return
    const wait = session.sentAt + FLUSH_MS - session.printedAt
    if (wait <= 0) return this.flush(id, session)
    session.timer = setTimeout(() => this.flush(id, session), wait)
  }

  private flush(id: string, session: Session) {
    if (session.timer) clearTimeout(session.timer)
    session.timer = null
    if (!session.waitingBytes) return
    const data = session.waiting.length === 1 ? session.waiting[0]! : Buffer.concat(session.waiting)
    session.waiting = []
    session.waitingBytes = 0
    session.sentAt = Date.now()
    this.events.output(id, data, session.screen.at - data.length)
  }

  private forget(id: string, session: Session) {
    this.sessions.delete(id)
    if (session.timer) clearTimeout(session.timer)
    session.screen.dispose()
  }

  /**
   * Types `command` into a shell once it's ready: after `waitFor` (a file) is
   * gone and the shell has shown its prompt. With `enter` it runs; without, it
   * waits at the prompt for the user.
   */
  private async typeWhenReady(id: string, command: string, enter: boolean, waitFor: string | undefined) {
    const session = this.sessions.get(id)
    const there = () => this.sessions.get(id) === session
    if (waitFor) {
      const until = Date.now() + WAIT_FOR_MAX_MS
      while (existsSync(waitFor) && Date.now() < until && there()) await sleep(1000)
    }
    // Its prompt: a note of its folder, which bash writes there (or, for sh, a moment).
    const until = Date.now() + 15_000
    while (there() && !readNote(id, 'cwd') && Date.now() < until) await sleep(100)
    await sleep(150)
    if (there()) session!.terminal.write(enter ? `${command}\r` : command)
  }
}
