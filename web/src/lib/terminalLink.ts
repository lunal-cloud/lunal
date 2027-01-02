import { FLOW_ACK_BYTES, type TerminalPlace, type TerminalState } from '@lunal/shared'

/*
 * A terminal's connection to its shell, apart from what draws it. The shell's
 * output is numbered (shared/src/terminal-stream.ts), so whatever happens to
 * the connection the screen stays as it is, and what comes next goes on from
 * there: a drop, core restarting, the laptop asleep for the night.
 *
 * It comes by two paths: through core, always there, and straight from the
 * sandbox where core offers it (DAEMON_TERMINAL_PORT in @lunal/shared), which
 * is quicker. Both may bring the same output for a moment; each piece is drawn
 * once, by its place. Either path starts with a `screen`: what's missing, or
 * all of it, and the last keystrokes the shell got. The ones after those are
 * sent again, and the shell takes each once, so none is lost, doubled or out
 * of order, on whichever path it went.
 *
 * A core from before this (`legacy`, while an update rolls out) doesn't number
 * anything: its output is drawn as it comes.
 */

/** What draws the shell. */
export interface LinkScreen {
  size(): { cols: number; rows: number }
  /**
   * Output, after what's there. `drawn` is called once it's on screen. `late`:
   * printed while nobody was connected, so what it asks the terminal isn't
   * waited for any more.
   */
  write(bytes: Uint8Array, drawn: () => void, late?: boolean): void
  /** A whole screen, in place of what's there; saved at `size`. */
  replace(bytes: Uint8Array, drawn: () => void, size?: { cols: number; rows: number }): void
}

/** `elsewhere`: another window took the shell; one shows it at a time. `asleep`: its sandbox is, until someone's back. */
export type LinkState = 'connecting' | 'ready' | 'asleep' | 'elsewhere'

export interface LinkOptions {
  /** The shell's name on the server: it's picked up if still running, else a new one starts. */
  terminal: string
  screen: LinkScreen
  /** A connection to core, maybe open already. */
  dial(): WebSocket
  token(): Promise<string | null>
  /** Someone is here: connecting may wake the sandbox. */
  wake(): boolean
  /** It's on screen: taken from another window that has it. Else that one keeps it. */
  shown(): boolean
  onState(state: LinkState): void
  /** What the screen shows already, from before a refresh. */
  have?: TerminalPlace | null
}

/** One way to the shell. */
interface Path {
  socket: WebSocket
  /** The `screen` whose bytes come next. */
  opening: TerminalState | null
  /** Where its next output goes. Null until its first `screen`. */
  place: TerminalPlace | null
  /** It tells places apart: a core from before that never sends a `screen`. */
  numbers: boolean
  /** Waiting for a `screen` it was asked for. */
  asked: boolean
  /** Drawn, and not acked yet. */
  drawn: number
  heardAt: number
}

interface Keys {
  n: number
  data: string
  at: number
  /** The shell they were typed in; null before the first one answered. */
  stream: string | null
  sent: boolean
}

/** The longest wait between tries to reconnect (the shell keeps running on the server). */
const MAX_RETRY_WAIT_MS = 10_000
/** A connection that lasts this long is a good one: after it, the next try is at once. */
const STABLE_MS = 5_000
/** How long a path may take to answer before it counts as dead. */
const ANSWER_MS = 8_000
const PROBE_ANSWER_MS = 4_000
/** Keys with no output after this long: is anyone there? */
const QUIET_MS = 3_000
/** …asked this often at most: a command reading a password says nothing either. */
const PROBE_EVERY_MS = 15_000
/** Keys waiting longer than this for a connection aren't meant any more. */
const MAX_KEYS_WAIT_MS = 2 * 60_000
/** Sent this long ago on a path that still answers: they arrived. */
const KEYS_ARRIVED_MS = 60_000
/** Messages stay under what every server takes. */
const MAX_INPUT_LENGTH = 16 * 1024
/** Tries to take the shell straight again after that drops. */
const DIRECT_RETRY_MS = [2_000, 10_000, 30_000, 120_000]

/** Cut so no message is too long, and no character in two. */
export const piecesOf = (data: string) => {
  const pieces: string[] = []
  for (let from = 0; from < data.length;) {
    let to = Math.min(data.length, from + MAX_INPUT_LENGTH)
    const last = data.charCodeAt(to - 1)
    if (to < data.length && last >= 0xd800 && last < 0xdc00) to--
    pieces.push(data.slice(from, to))
    from = to
  }
  return pieces
}

export class TerminalLink {
  private readonly client = crypto.randomUUID()
  private core: Path | null = null
  private direct: Path | null = null
  private legacy = false
  /** Core was asked for the shell on the connection there is. */
  private signedIn = false
  private state: LinkState = 'connecting'
  /** What's on screen. */
  private place: TerminalPlace | null
  private keys: Keys[] = []
  private n = 0
  private closed = false
  private retries = 0
  private readyAt = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private openTimer: ReturnType<typeof setTimeout> | undefined
  private directTimer: ReturnType<typeof setTimeout> | undefined
  private directRetryTimer: ReturnType<typeof setTimeout> | undefined
  private directTries = 0
  private quietTimer: ReturnType<typeof setTimeout> | undefined
  private probeTimer: ReturnType<typeof setTimeout> | undefined
  private probedAt = 0

  private readonly options: LinkOptions

  constructor(options: LinkOptions) {
    this.options = options
    this.place = options.have ? { ...options.have } : null
  }

  /** What's on screen, to go on from after a refresh. Null when it can't be told. */
  get at(): TerminalPlace | null {
    return this.place && { ...this.place }
  }

  get current() {
    return this.state
  }

  /** Connects, or tries again now if it's waiting to. */
  connect() {
    if (this.closed || this.core) return
    clearTimeout(this.retryTimer)
    let socket: WebSocket
    try {
      socket = this.options.dial()
    } catch {
      return this.retry()
    }
    socket.binaryType = 'arraybuffer'
    const path: Path = { socket, opening: null, place: null, numbers: false, asked: false, drawn: 0, heardAt: 0 }
    this.core = path
    this.legacy = false
    this.signedIn = false
    if (this.state !== 'ready') this.to('connecting')
    const signIn = async () => {
      const token = await this.options.token()
      if (this.core !== path) return
      this.signedIn = true
      const straight = !!this.direct?.place
      if (straight) path.numbers = true
      this.send(path, {
        type: 'auth',
        token: token ?? '',
        terminal: this.options.terminal,
        ...this.options.screen.size(),
        wake: this.options.wake(),
        ifFree: !this.options.shown(),
        // Output is acked as it's drawn, so a flood can't bury keystrokes (see TerminalPacer).
        flow: true,
        direct: true,
        sync: { client: this.client, have: this.place ?? undefined },
        // Still connected straight: only its end, and what follows if that drops, come from core.
        straight: straight || undefined,
      })
    }
    if (socket.readyState === WebSocket.OPEN) void signIn()
    else {
      this.openTimer = setTimeout(() => this.drop(path), ANSWER_MS)
      socket.onopen = () => {
        clearTimeout(this.openTimer)
        void signIn()
      }
    }
    socket.onmessage = (event) => {
      if (this.core !== path) return
      path.heardAt = Date.now()
      if (event.data instanceof ArrayBuffer) this.receive(path, new Uint8Array(event.data))
      else this.coreSaid(path, event.data as string)
    }
    socket.onclose = () => this.drop(path)
  }

  /** Keystrokes, or a paste. */
  input(data: string) {
    const now = Date.now()
    this.keys = this.keys.filter((keys) => !keys.sent || now - keys.at < KEYS_ARRIVED_MS)
    for (const piece of piecesOf(data)) {
      const keys: Keys = { n: ++this.n, data: piece, at: now, stream: this.place?.stream ?? null, sent: false }
      if (!this.legacy) this.keys.push(keys)
      const path = this.best()
      if (path) this.type(path, keys)
    }
    if (this.state === 'asleep') this.connect()
    this.listenForAnswer()
  }

  /** The screen has another size now. */
  resize() {
    const size = { type: 'resize', ...this.options.screen.size() }
    // Straight first: it's the one that counts there. Core keeps it for when that drops.
    if (this.direct?.place) this.send(this.direct, size)
    if (this.core) this.send(this.core, size)
  }

  /** Someone's back, or the network is: tries again now, and makes sure what looks connected is. */
  check() {
    if (this.closed || this.state === 'elsewhere') return
    if (!this.core) return this.connect()
    this.probe()
  }

  /** Starts over: everything dialed again, and the screen drawn afresh. */
  restart() {
    if (this.closed) return
    this.leaveDirect()
    const { core } = this
    this.place = null
    this.retries = 0
    if (this.state === 'asleep' || this.state === 'elsewhere') this.to('connecting')
    if (core) this.drop(core)
    else this.connect()
  }

  /** Another window had it: taken back. */
  takeBack() {
    if (this.state !== 'elsewhere') return
    this.to('connecting')
    this.connect()
  }

  /** Lets go of the shell, which keeps running; with `end`, ends it. Returns whether it could say so. */
  close({ end = false } = {}) {
    if (this.closed) return false
    this.closed = true
    for (const timer of [this.retryTimer, this.openTimer, this.directTimer, this.directRetryTimer, this.quietTimer, this.probeTimer])
      clearTimeout(timer)
    const { core, direct } = this
    this.core = this.direct = null
    const ended = !!core && end && this.signedIn && this.send(core, { type: 'close' })
    direct?.socket.close()
    core?.socket.close()
    return ended
  }

  // ---- What comes in ----

  private coreSaid(path: Path, text: string) {
    let message: Partial<TerminalState> & { type?: string; code?: unknown; url?: string; ticket?: string }
    try {
      message = JSON.parse(text) as typeof message
    } catch {
      return
    }
    switch (message.type) {
      case 'screen':
        path.numbers = true
        path.opening = message as TerminalState
        return
      case 'reconnecting':
        // The sandbox's own link to core dropped: a screen follows when it's back. Straight, it may well still be there.
        path.place = null
        this.settle()
        return
      case 'direct':
        if (!this.legacy && message.url && message.ticket) this.goDirect(message.url, message.ticket)
        return
      case 'exit':
        // The shell ended (exit typed): a new one, straight away, which has seen none of this.
        this.place = null
        this.keys = []
        this.leaveDirect()
        return
      case 'error':
        // The socket closes next.
        if (message.code === 'taken') this.leave('elsewhere')
        else if (message.code === 'asleep') this.leave('asleep')
        return
      case 'reset':
        this.legacy = true
        this.options.screen.replace(new Uint8Array(), () => {})
        return
      case 'ready':
        this.legacy = true
        this.settle()
    }
  }

  private receive(path: Path, bytes: Uint8Array) {
    const drawn = () => this.drew(path, bytes.length)
    const { opening } = path
    if (opening) {
      path.opening = null
      path.asked = false
      this.open(path, opening, bytes, drawn)
    } else if (path.place) this.feed(path, path.place, bytes, drawn)
    else if (path === this.core && !path.numbers) {
      // Nothing said where it goes: a core that doesn't number it, and starts with the whole screen.
      if (!this.legacy) this.options.screen.replace(new Uint8Array(), () => {})
      this.legacy = true
      this.place = null
      this.options.screen.write(bytes, drawn)
    } else drawn()
  }

  /** A path's `screen`: it's live from here on. */
  private open(path: Path, { stream, at, reset, typed, cols, rows }: TerminalState, bytes: Uint8Array, drawn: () => void) {
    const here = this.place
    const size = this.options.screen.size()
    const late = !this.best()
    if (reset) {
      path.place = { stream, at }
      // The other path may have gone further since.
      if (here?.stream === stream && here.at > at) drawn()
      else {
        this.place = { stream, at }
        this.options.screen.replace(bytes, drawn, { cols, rows })
      }
    } else {
      path.place = { stream, at }
      this.feed(path, path.place, bytes, drawn, late)
    }
    if (path === this.direct) {
      clearTimeout(this.directTimer)
      this.directTries = 0
    }
    // Resized since it was asked for.
    if (cols !== size.cols || rows !== size.rows) this.send(path, { type: 'resize', ...size })
    this.settle()
    this.typeAgain(stream, typed)
  }

  /** Output for its place: what's drawn already is skipped, and what's missing asked for. */
  private feed(path: Path, place: TerminalPlace, bytes: Uint8Array, drawn: () => void, late = false) {
    const from = place.at
    place.at += bytes.length
    const here = this.place
    if (here?.stream !== place.stream || from > here.at) {
      this.ask(path)
      return drawn()
    }
    if (place.at <= here.at) return drawn()
    const fresh = bytes.subarray(here.at - from)
    here.at = place.at
    this.options.screen.write(fresh, drawn, late)
  }

  private drew(path: Path, bytes: number) {
    path.drawn += bytes
    if (path.drawn < FLOW_ACK_BYTES) return
    this.send(path, { type: 'ack', bytes: path.drawn })
    path.drawn = 0
  }

  private ask(path: Path) {
    if (path.asked) return
    path.asked = true
    this.send(path, { type: 'sync', have: this.place ?? undefined })
  }

  // ---- Keystrokes ----

  /** The path keystrokes take. */
  private best() {
    if (this.direct?.place) return this.direct
    return this.core && (this.core.place || (this.legacy && this.state === 'ready')) ? this.core : null
  }

  private type(path: Path, keys: Keys) {
    if (this.send(path, { type: 'input', data: keys.data, n: keys.n })) keys.sent = true
  }

  /** The shell got everything up to `typed`: the rest goes again, in order. */
  private typeAgain(stream: string, typed: number) {
    const now = Date.now()
    this.keys = this.keys.filter(
      (keys) =>
        keys.n > typed &&
        // Typed in the shell before this one, or so long ago it would come as a surprise.
        (keys.stream ?? stream) === stream &&
        (keys.sent || now - keys.at < MAX_KEYS_WAIT_MS),
    )
    const path = this.best()
    for (const keys of this.keys) {
      keys.stream = stream
      if (path) this.type(path, keys)
    }
  }

  // ---- Paths ----

  /** The shell straight from the sandbox's daemon, beside core. */
  private goDirect(url: string, ticket: string) {
    if (this.direct) return
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch {
      return
    }
    socket.binaryType = 'arraybuffer'
    const path: Path = { socket, opening: null, place: null, numbers: false, asked: false, drawn: 0, heardAt: 0 }
    this.direct = path
    this.directTimer = setTimeout(() => this.drop(path), ANSWER_MS)
    socket.onopen = () =>
      this.send(path, {
        type: 'auth',
        ticket,
        flow: true,
        ...this.options.screen.size(),
        sync: { client: this.client, have: this.place ?? undefined },
      })
    socket.onmessage = (event) => {
      if (this.direct !== path) return
      path.heardAt = Date.now()
      if (event.data instanceof ArrayBuffer) return this.receive(path, new Uint8Array(event.data))
      try {
        const message = JSON.parse(event.data as string) as TerminalState & { type: string }
        if (message.type === 'screen') path.opening = message
      } catch {
        // Ignore anything we don't understand.
      }
    }
    socket.onclose = () => this.drop(path)
  }

  /** A path is gone, or as good as: the other carries on, or it's dialed again. */
  private drop(path: Path) {
    path.socket.onopen = path.socket.onmessage = path.socket.onclose = null
    path.socket.close()
    if (path === this.direct) {
      clearTimeout(this.directTimer)
      this.direct = null
      // Core sends from here on again.
      if (this.core) this.send(this.core, { type: 'direct-off', have: this.place ?? undefined })
      if (this.core?.place) this.core.place = null
      this.settle()
      const wait = DIRECT_RETRY_MS[this.directTries++]
      clearTimeout(this.directRetryTimer)
      if (wait) this.directRetryTimer = setTimeout(() => this.core && !this.direct && this.send(this.core, { type: 'direct-on' }), wait)
    } else if (path === this.core) {
      clearTimeout(this.openTimer)
      this.core = null
      if (this.readyAt && Date.now() - this.readyAt > STABLE_MS) this.retries = 0
      this.settle()
      // Nobody to dial for: until someone's back, or takes it back.
      if (this.state !== 'asleep' && this.state !== 'elsewhere') this.retry()
    }
  }

  /** Let go of, and not dialed again until someone asks. */
  private leave(state: 'asleep' | 'elsewhere') {
    // Straight, it's still there: core will say so when it's linked again.
    if (state === 'asleep' && this.direct?.place) return
    this.leaveDirect()
    this.to(state)
  }

  private leaveDirect() {
    const { direct } = this
    this.direct = null
    clearTimeout(this.directTimer)
    clearTimeout(this.directRetryTimer)
    direct?.socket.close()
  }

  /** Dialed again, sooner at first. */
  private retry() {
    if (this.closed) return
    const wait = this.retries === 0 ? 0 : Math.min(250 * 2 ** this.retries, MAX_RETRY_WAIT_MS)
    this.retries++
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.connect(), wait)
  }

  private settle() {
    const ready = !!this.best() || (this.legacy && !!this.core)
    if (ready) {
      if (this.state !== 'ready') this.readyAt = Date.now()
      this.to('ready')
    } else if (this.state === 'ready') this.to('connecting')
  }

  private to(state: LinkState) {
    if (this.closed || this.state === state) return
    this.state = state
    this.options.onState(state)
  }

  private send(path: Path, message: object) {
    if (path.socket.readyState !== WebSocket.OPEN) return false
    path.socket.send(JSON.stringify(message))
    return true
  }

  // ---- Dead ends ----

  /** A connection can be gone without a word (a laptop's sleep, another network): keys no one answers find out. */
  private listenForAnswer() {
    const path = this.best()
    if (!path || this.quietTimer) return
    const at = Date.now()
    this.quietTimer = setTimeout(() => {
      this.quietTimer = undefined
      if (path.heardAt < at && Date.now() - this.probedAt > PROBE_EVERY_MS) this.probe()
    }, QUIET_MS)
  }

  /** Says something on each path, to hear something back. */
  private probe() {
    if (this.legacy || this.probeTimer) return
    const asked = [this.direct, this.core].filter((path) => path && this.send(path, { type: 'ping' })) as Path[]
    if (!asked.length) return
    this.probedAt = Date.now()
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined
      for (const path of asked) if (path.heardAt < this.probedAt && (path === this.direct || path === this.core)) this.drop(path)
    }, PROBE_ANSWER_MS)
  }
}
