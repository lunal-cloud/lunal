import type { IBufferCell, Terminal } from '@xterm/xterm'

/*
 * Local echo: shows a keystroke's effect the moment it's pressed instead of
 * waiting a full round trip for the shell in the sandbox to echo it back.
 * Mosh-style prediction, checked against the screen:
 *
 * - We model the cursor's line as cells (character + colours) and predict what
 *   line-editing keys do to it: typing and pasting (insert at the cursor),
 *   Backspace, Delete, ←/→, Home/End, Ctrl+A/E/B/F, Ctrl+W, Ctrl+U, Ctrl+K,
 *   and the word keys (Alt+B/F/D, Alt+Backspace, Option/Ctrl+←/→).
 *   Anything else (Enter, Tab, ↑/↓, other Ctrl keys) goes to the shell
 *   untouched and shows when the shell answers.
 * - The guess is drawn on top of the shell's line. Before each chunk of shell
 *   output it's swapped back for the shell's own cells, the output is
 *   applied, and the resulting line is compared with what our keystrokes
 *   predict. The longest run of keystrokes it agrees with is confirmed; the
 *   rest is redrawn. Comparing text on screen, not echo bytes, is what makes
 *   colourful shells (zsh highlighting) and mid-line redraws work.
 * - Swap back, shell output, and redraw land in one parse, so the screen
 *   never renders a frame without the guess (no flicker).
 * - Only keys on the input part of the line are predicted: never into the
 *   prompt, never past the right edge, not on password-looking prompts, and
 *   not in full-screen apps (vim, htop: the alternate screen).
 * - If the shell doesn't answer in time (hidden input, an app drawing its own
 *   UI), the guess is dropped and paused until Enter. "In time" follows the
 *   measured round trip (a few times it, at least CONFIRM_TIMEOUT_MS), so a
 *   far-away sandbox or a slow moment doesn't switch prediction off.
 */

type Cell = { ch: string; width: number; sgr: string }
type LineState = { cells: Cell[]; cursor: number }
type Base = LineState & {
  /** Absolute buffer row of the line. */
  row: number
  /** First cell of the user's input (end of the prompt). */
  start: number
}

const RESET = '\x1b[0m'
const BLANK: Cell = { ch: ' ', width: 1, sgr: RESET }
const PRINTABLE = /^[\x20-\x7e]+$/
const SECRET_PROMPT = /pass(word|phrase)|passcode|\bpin\b|token|secret|otp/i
/** Characters prompts usually end with, followed by a space. */
const PROMPT_ENDS = new Set(['$', '#', '%', '>', '❯', '»', '➜', 'λ', '›', '→'])
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
/** The least time a guess waits for the shell to confirm it. */
const CONFIRM_TIMEOUT_MS = 1500
/** …and the most, however slow the round trip has been. */
const MAX_CONFIRM_TIMEOUT_MS = 8000
/** How many round trips a guess waits for. */
const CONFIRM_RTTS = 4
/** How long to keep showing the guess while the shell's redraw is still arriving. */
const HOLD_MS = 300
/** Output this recent means the shell is still drawing: keep holding. */
const QUIET_MS = 100
/** Never hold longer than this, even if output keeps coming. */
const MAX_HOLD_MS = 2000
/** Full terminal reset (RIS). */
const RESET_SCREEN = '\x1bc'
/** How long to wait for the rest of an escape sequence split across chunks. */
const CARRY_MS = 50
/**
 * Guesses are only confirmed once the shell's output pauses this long. While
 * it's still drawing (a redraw sweeps the cursor across the line), the line
 * passes through states that can match a guess by coincidence.
 */
const SETTLE_MS = 15
// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const SGR = /\x1b\[([0-9;:]*)m/g
/** Colour changes kept since the shell's last reset; past this we keep the newest. */
const MAX_SGR = 32

const KEYS: Record<string, string> = {
  '\x7f': 'backspace',
  '\b': 'backspace',
  '\x1b[3~': 'delete',
  '\x1b[D': 'left',
  '\x1bOD': 'left',
  '\x02': 'left',
  '\x1b[C': 'right',
  '\x1bOC': 'right',
  '\x06': 'right',
  '\x1b[H': 'home',
  '\x1bOH': 'home',
  '\x1b[1~': 'home',
  '\x01': 'home',
  '\x1b[F': 'end',
  '\x1bOF': 'end',
  '\x1b[4~': 'end',
  '\x05': 'end',
  '\x17': 'killWord',
  '\x15': 'killToStart',
  '\x0b': 'killToEnd',
  // Readline's word keys (Option+←/→ on a Mac, Ctrl+←/→ elsewhere, Option+Backspace).
  '\x1bb': 'wordLeft',
  '\x1b[1;3D': 'wordLeft',
  '\x1b[1;5D': 'wordLeft',
  '\x1bf': 'wordRight',
  '\x1b[1;3C': 'wordRight',
  '\x1b[1;5C': 'wordRight',
  '\x1b\x7f': 'killWordLeft',
  '\x1b\b': 'killWordLeft',
  '\x1bd': 'killWordRight',
}

/**
 * Keys whose meaning differs between shells (zsh's words include `-` and `.`,
 * its Ctrl+U clears the whole line). If the shell disagrees with our guess for
 * one, we stop guessing it for the session and let the shell draw it.
 */
const SHELL_SPECIFIC = new Set([
  'home',
  'end',
  'killWord',
  'killToStart',
  'killToEnd',
  'wordLeft',
  'wordRight',
  'killWordLeft',
  'killWordRight',
])

// ---- Cells -----------------------------------------------------------------

const colour = (rgb: boolean, palette: boolean, value: number, base: number, bright: number) => {
  if (rgb) return `${base + 8};2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`
  if (!palette) return null
  if (value < 8) return `${base + value}`
  if (value < 16) return `${bright + value - 8}`
  return `${base + 8};5;${value}`
}

/** The SGR sequence that reproduces a cell's colours and style. */
const sgrOf = (cell: IBufferCell) => {
  if (cell.isAttributeDefault()) return RESET
  const params = ['0']
  if (cell.isBold()) params.push('1')
  if (cell.isDim()) params.push('2')
  if (cell.isItalic()) params.push('3')
  if (cell.isUnderline()) params.push('4')
  if (cell.isBlink()) params.push('5')
  if (cell.isInverse()) params.push('7')
  if (cell.isInvisible()) params.push('8')
  if (cell.isStrikethrough()) params.push('9')
  if (cell.isOverline()) params.push('53')
  const fg = colour(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor(), 30, 90)
  const bg = colour(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor(), 40, 100)
  if (fg) params.push(fg)
  if (bg) params.push(bg)
  return `\x1b[${params.join(';')}m`
}

const isBlank = (cell: Cell | undefined) => !cell || cell.ch === ' '
/** Readline's idea of a word character: letters and digits. */
const isWordChar = (cell: Cell | undefined) => !!cell && (/^[A-Za-z0-9]$/.test(cell.ch) || cell.ch > '\x7f')
const sameCell = (a: Cell | undefined, b: Cell | undefined) => (a ?? BLANK).ch === (b ?? BLANK).ch && (a ?? BLANK).sgr === (b ?? BLANK).sgr
const columnOf = (cells: Cell[], index: number) => {
  let column = 0
  for (let i = 0; i < index; i++) column += cells[i]?.width ?? 1
  return column
}
const textOf = (cells: Cell[], from = 0, to = cells.length) =>
  cells
    .slice(from, to)
    .map((cell) => cell.ch)
    .join('')

/** Same line text (trailing blanks aside) and cursor. */
const sameLine = (a: LineState, b: LineState) => a.cursor === b.cursor && textOf(a.cells).trimEnd() === textOf(b.cells).trimEnd()
const sameState = (a: LineState, b: LineState) =>
  a.cursor === b.cursor && a.cells.length === b.cells.length && a.cells.every((cell, i) => sameCell(cell, b.cells[i]))
/** Same text left of the cursor: enough when the right side is noise (an autosuggestion). */
const sameInput = (a: LineState, b: LineState) => a.cursor === b.cursor && textOf(a.cells, 0, a.cursor) === textOf(b.cells, 0, b.cursor)

// ---- Line editing ----------------------------------------------------------

/**
 * Index of the first blank of a run of two or more at or after `from`, or the
 * end. Text past such a gap (a right-hand prompt) stays put while the input
 * left of it grows and shrinks.
 */
const gapAt = (cells: Cell[], from: number) => {
  for (let i = from; i < cells.length; i++) if (isBlank(cells[i]) && isBlank(cells[i + 1])) return i
  return cells.length
}

const countBlanks = (cells: Cell[], from: number) => {
  let n = 0
  while (from + n < cells.length && isBlank(cells[from + n])) n++
  return n
}

/** Last input cell: the end of the text before the next gap. */
const inputEnd = (cells: Cell[], from: number) => {
  let end = gapAt(cells, from)
  while (end > from && isBlank(cells[end - 1])) end--
  return end
}

const insertAt = (cells: Cell[], at: number, inserted: Cell[]) => {
  const gap = gapAt(cells, at)
  // Take room from the gap (keeping one blank) so whatever follows it doesn't move.
  if (gap < cells.length) cells.splice(gap, Math.min(inserted.length, countBlanks(cells, gap) - 1))
  cells.splice(at, 0, ...inserted)
}

const removeRange = (cells: Cell[], from: number, to: number) => {
  if (to <= from) return
  const gap = gapAt(cells, to)
  // Give the room back to the gap, for the same reason.
  if (gap < cells.length) cells.splice(gap, 0, ...Array.from({ length: to - from }, () => BLANK))
  cells.splice(from, to - from)
}

const trimEnd = (cells: Cell[]) => {
  while (cells.length && cells[cells.length - 1]!.ch === ' ' && cells[cells.length - 1]!.sgr === RESET) cells.pop()
}

/** Start of the word left of `from`, as Alt+B / Alt+Backspace see it. */
const wordStart = (cells: Cell[], from: number, start: number) => {
  let i = from
  while (i > start && !isWordChar(cells[i - 1])) i--
  while (i > start && isWordChar(cells[i - 1])) i--
  return i
}

/** End of the word right of `from`, as Alt+F / Alt+D see it. */
const wordEnd = (cells: Cell[], from: number, end: number) => {
  let i = from
  while (i < end && !isWordChar(cells[i])) i++
  while (i < end && isWordChar(cells[i])) i++
  return i
}

/** The line after one keystroke, or null if we can't predict it. */
const applyKey = (state: LineState, data: string, start: number, cols: number, sgr: string): LineState | null => {
  const cells = [...state.cells]
  let cursor = state.cursor
  while (cells.length < cursor) cells.push(BLANK)

  const pasted = data.startsWith(PASTE_START) && data.endsWith(PASTE_END) ? data.slice(PASTE_START.length, -PASTE_END.length) : null
  const text = pasted ?? data
  const key = KEYS[data]

  if (!key && PRINTABLE.test(text)) {
    // The shell echoes in its current colours.
    insertAt(
      cells,
      cursor,
      [...text].map((ch) => ({ ch, width: 1, sgr })),
    )
    cursor += text.length
  } else if (key === 'backspace') {
    if (cursor > start) {
      cursor -= 1
      removeRange(cells, cursor, cursor + 1)
    }
  } else if (key === 'delete') {
    if (cursor < inputEnd(cells, start)) removeRange(cells, cursor, cursor + 1)
  } else if (key === 'left') {
    if (cursor > start) cursor -= 1
  } else if (key === 'right') {
    if (cursor < inputEnd(cells, start)) cursor += 1
  } else if (key === 'home') {
    cursor = start
  } else if (key === 'end') {
    cursor = Math.max(cursor, inputEnd(cells, start))
  } else if (key === 'killWord') {
    let from = cursor
    while (from > start && isBlank(cells[from - 1])) from--
    while (from > start && !isBlank(cells[from - 1])) from--
    removeRange(cells, from, cursor)
    cursor = from
  } else if (key === 'killToStart') {
    removeRange(cells, start, cursor)
    cursor = start
  } else if (key === 'killToEnd') {
    removeRange(cells, cursor, inputEnd(cells, start))
  } else if (key === 'wordLeft') {
    cursor = wordStart(cells, cursor, start)
  } else if (key === 'wordRight') {
    cursor = Math.max(cursor, wordEnd(cells, cursor, inputEnd(cells, start)))
  } else if (key === 'killWordLeft') {
    const from = wordStart(cells, cursor, start)
    removeRange(cells, from, cursor)
    cursor = from
  } else if (key === 'killWordRight') {
    removeRange(cells, cursor, wordEnd(cells, cursor, inputEnd(cells, start)))
  } else {
    return null
  }

  trimEnd(cells)
  // Stay clear of the right edge: wrapping is the shell's business.
  if (columnOf(cells, Math.max(cells.length, cursor)) >= cols - 1) return null
  return { cells, cursor }
}

const applyKeys = (state: LineState, keys: readonly string[], start: number, cols: number, sgr: string) => {
  let current: LineState | null = state
  for (const key of keys) {
    current = applyKey(current, key, start, cols, sgr)
    if (!current) return null
  }
  return current
}

/** Escape sequence that turns `from` into `to` on screen, cursor included, ending in colours `sgr`. */
const render = (from: LineState, to: LineState, sgr: string) => {
  const length = Math.max(from.cells.length, to.cells.length)
  let first = 0
  while (first < length && sameCell(from.cells[first], to.cells[first])) first++

  let out = ''
  if (first < length) {
    out += `\x1b[${columnOf(to.cells, first) + 1}G`
    let current = ''
    for (const cell of to.cells.slice(first)) {
      if (cell.sgr !== current) out += current = cell.sgr
      out += cell.ch
    }
    out += `${RESET}\x1b[K`
  }
  return `${out}${sgr}\x1b[${columnOf(to.cells, to.cursor) + 1}G`
}

/** Whether an escape sequence (starting at ESC) has fully arrived. */
const isComplete = (sequence: string) => {
  if (sequence.length < 2) return false
  const kind = sequence[1]!
  // CSI: parameters, intermediates, then one final byte.
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  if (kind === '[') return /^\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/.test(sequence)
  // OSC, DCS, APC, PM, SOS: a string ended by BEL or ESC \.
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  if (']P_^X'.includes(kind)) return /\x07|\x1b\\/.test(sequence.slice(2))
  // ESC ( B and friends take one more byte.
  if (kind >= ' ' && kind <= '/') return sequence.length >= 3
  return true
}

/**
 * Splits off an escape sequence at the end of a chunk that hasn't finished
 * arriving. Drawing in the middle of one would corrupt it (stray `[K` on
 * screen), so it waits for the rest.
 */
const splitIncomplete = (text: string): [string, string] => {
  const at = text.lastIndexOf('\x1b')
  if (at < 0 || text.length - at > 512 || isComplete(text.slice(at))) return [text, '']
  return [text.slice(0, at), text.slice(at)]
}

// ---- Predictor -------------------------------------------------------------

export class LocalEcho {
  /** Set while the shell is connected; nothing is predicted otherwise. */
  enabled = false

  private readonly term: Terminal
  /** The line our pending keystrokes apply to: the last one the shell confirmed. Null until we next look. */
  private base: Base | null = null
  /**
   * The line as the shell has drawn it so far, under the guess. Usually the
   * same as `base`; differs while a redraw is still arriving in pieces.
   */
  private truth: LineState | null = null
  /** `base` is partly our model, not the shell's line: keep checking even with nothing pending. */
  private unsettled = false
  /** Predicted keystrokes the shell hasn't confirmed yet. */
  private pending: string[] = []
  /** When each pending keystroke was sent, to measure the round trip. */
  private pendingAt: number[] = []
  /** Smoothed round trip from a keystroke to the shell's echo of it, once measured. */
  private rtt = 0
  /** What's on screen while a guess shows; null when the screen is the shell's. */
  private drawn: LineState | null = null
  /** An unpredicted key went out after pending ones: stop guessing until they settle. */
  private frozen = false
  private suspended = false
  /** Shell-specific keys this shell has disagreed with us about. */
  private readonly distrusted = new Set<string>()
  /** The prompt we last found, so its end survives edits that make it ambiguous. */
  private prompt: { row: number; start: number; text: string } | null = null

  /** Writes xterm hasn't parsed yet; the buffer is stale while > 0. */
  private inFlight = 0
  /** Keystrokes waiting for the buffer to catch up before we decide on them. */
  private keys: string[] = []
  /** Shell output waiting for the previous chunk to be checked. */
  private incoming: string[] = []
  /** Told once the output handed in with them is on screen (flow control's acks). */
  private onDrawn: (() => void)[] = []
  private reconciling = false
  /**
   * The colour changes the shell has sent since its last reset. Replayed after
   * we draw, so its next output comes out in the colours it expects. (Saving
   * and restoring with ESC 7 / ESC 8 would clobber a cursor the app saved.)
   */
  private shellSgr: string[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private holdTimer: ReturnType<typeof setTimeout> | undefined
  private holdStarted = 0
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private lastOutputAt = 0
  /** The start of an escape sequence still arriving. */
  private carry = ''
  private carryTimer: ReturnType<typeof setTimeout> | undefined
  private readonly decoder = new TextDecoder()

  constructor(term: Terminal) {
    this.term = term
  }

  /**
   * Call with each keystroke, as it's sent to the shell. Its echo is at least
   * a round trip away, so waiting a few milliseconds for xterm to finish
   * parsing (and the cursor to be accurate) is always safe.
   */
  input(data: string) {
    this.keys.push(data)
    this.drain()
  }

  /** Call with each chunk of shell output instead of writing it to the terminal. */
  output(bytes: Uint8Array, drawn?: () => void) {
    if (drawn) this.onDrawn.push(drawn)
    clearTimeout(this.carryTimer)
    const [text, carry] = splitIncomplete(this.carry + this.decoder.decode(bytes, { stream: true }))
    this.carry = carry
    // Not a sequence after all, or the rest got lost: let it through as is.
    if (carry) this.carryTimer = setTimeout(() => this.receive(this.takeCarry()), CARRY_MS)
    this.receive(text)
  }

  /** Call with a whole screen to draw in place of what's there. */
  replace(screen: string, drawn?: () => void) {
    clearTimeout(this.carryTimer)
    this.carry = ''
    this.decoder.decode() // drops half a character
    this.clearTimer()
    this.forget() // the guess goes with the screen under it
    if (drawn) this.onDrawn.push(drawn)
    this.receive(RESET_SCREEN + screen)
  }

  /** Whether all the output handed in is on screen, and nothing but it: no guess, no half a sequence. */
  get still() {
    return !this.carry && !this.drawn && !this.inFlight && !this.incoming.length
  }

  private takeCarry() {
    const carry = this.carry
    this.carry = ''
    return carry
  }

  private receive(text: string) {
    if (!text) return
    this.lastOutputAt = Date.now()
    this.incoming.push(text)
    if (!this.reconciling) this.flushOutput()
  }

  /** Puts back what the shell drew and forgets the guess; `done` runs once that's on screen. */
  reset(done?: () => void) {
    this.clearTimer()
    const restore = this.drawn && this.truth ? render(this.drawn, this.truth, this.sgr()) : ''
    this.forget()
    if (restore) this.write(restore, done)
    else done?.()
  }

  dispose() {
    this.clearTimer()
    clearTimeout(this.holdTimer)
    clearTimeout(this.carryTimer)
    clearTimeout(this.settleTimer)
    this.keys = []
  }

  // ---- Keystrokes ----

  private drain() {
    while (this.keys.length && this.inFlight === 0) this.handle(this.keys.shift()!)
  }

  private handle(data: string) {
    // Enter or Ctrl+C: the next line may echo again.
    if (data === '\r' || data === '\x03') this.suspended = false

    const next = this.predict(data)
    if (!next) {
      if (this.pending.length) this.frozen = true
      else this.base = this.truth = null
      return
    }
    const shown = this.drawn ?? this.truth ?? this.base!
    // A key that changes nothing (Backspace at the prompt) needs no confirming.
    if (shown.cursor === next.cursor && textOf(shown.cells) === textOf(next.cells)) return
    this.pending.push(data)
    this.pendingAt.push(Date.now())
    this.write(render(shown, next, this.sgr()))
    this.drawn = next
    this.armTimer()
  }

  private predict(data: string) {
    if (!this.enabled || this.suspended || this.frozen) return null
    if (this.distrusted.has(KEYS[data] ?? '')) return null
    if (!this.base) {
      this.base = this.snapshot()
      this.truth = this.base
    }
    if (!this.base) return null
    if (SECRET_PROMPT.test(textOf(this.base.cells, 0, this.base.cursor))) return null
    const cols = this.term.cols
    const sgr = this.sgr()
    const current = applyKeys(this.base, this.pending, this.base.start, cols, sgr)
    return current && applyKey(current, data, this.base.start, cols, sgr)
  }

  // ---- Shell output ----

  private flushOutput() {
    const text = this.incoming.join('')
    this.incoming = []
    this.clearTimer()
    // Swap the guess back for the shell's cells, then apply its output on top.
    const restore = this.drawn && this.truth ? render(this.drawn, this.truth, this.sgr()) : ''
    this.drawn = null
    this.trackSgr(text)
    this.reconciling = true
    const drawn = this.onDrawn
    this.onDrawn = []
    this.write(restore + text, () => {
      for (const done of drawn) done()
      this.afterOutput()
      this.reconciling = false
      if (this.incoming.length) this.flushOutput()
    })
  }

  /** Runs once the shell's output is parsed: confirm what it agrees with, redraw the rest. */
  private afterOutput() {
    const base = this.base
    if (!base || (!this.pending.length && !this.unsettled)) {
      this.base = this.truth = null
      this.frozen = false
      return
    }
    const actual = this.snapshot()
    if (!actual || actual.row !== base.row) return this.forget()
    this.truth = actual
    // Keep the guess drawn over whatever the shell has drawn so far; confirm
    // once its output pauses.
    this.match(actual, actual, false)
    clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(() => this.settle(), SETTLE_MS)
  }

  private settle() {
    this.settleTimer = undefined
    // More output is being applied: it schedules its own settle.
    if (this.reconciling || !this.base || !this.truth) return
    this.match(this.truth, this.drawn ?? this.truth, true)
  }

  /**
   * Confirms the pending keys the shell's line agrees with and draws the rest
   * over it. `shown` is what's on screen now. Returns whether the line matched
   * exactly.
   */
  private match(actual: LineState, shown: LineState, final: boolean) {
    const base = this.base!

    // Earliest match wins. Typing then deleting passes through the same line
    // twice; if we jumped to the later one we'd skip the shell's echoes of the
    // keys in between. Keys between two equal lines cancel out, so keeping
    // them pending never changes what we draw.
    const cols = this.term.cols
    const sgr = this.sgr()
    let confirmed = -1
    let expected: LineState | null = null
    let exact = false
    for (const matches of final ? [sameLine, sameInput] : []) {
      for (let k = 0; k <= this.pending.length && confirmed < 0; k++) {
        const candidate = applyKeys(base, this.pending.slice(0, k), base.start, cols, sgr)
        if (candidate && matches(candidate, actual)) {
          confirmed = k
          expected = candidate
        }
      }
      if (confirmed >= 0) {
        exact = matches === sameLine
        break
      }
    }

    let nextBase: Base = base
    if (confirmed < 0 || !expected) {
      // Most likely a redraw that's only partly here: keep showing the guess
      // over it. If the shell still disagrees once it's quiet, it wins.
      if (final) this.hold()
    } else if (exact) {
      clearTimeout(this.holdTimer)
      this.holdTimer = undefined
      this.unsettled = false
      nextBase = { ...actual, row: base.row, start: base.start }
      this.confirm(confirmed)
    } else {
      // Only the text up to the cursor agrees. The rest may be a redraw still
      // arriving or an autosuggestion: keep our version of it, for a moment.
      this.hold()
      this.unsettled = true
      nextBase = {
        ...actual,
        row: base.row,
        cells: [...actual.cells.slice(0, actual.cursor), ...expected.cells.slice(expected.cursor)],
        start: base.start,
      }
      this.confirm(confirmed)
    }
    this.base = nextBase

    if (!this.pending.length && this.frozen) {
      this.reset()
      return false
    }
    const next = applyKeys(nextBase, this.pending, nextBase.start, cols, sgr)
    if (!next) {
      this.reset()
      return false
    }
    if (!sameState(next, shown)) this.write(render(shown, next, sgr))
    this.drawn = sameState(next, actual) ? null : next
    if (this.pending.length) this.armTimer()
    return exact
  }

  /** The first `count` pending keys are confirmed: the last of them times the round trip. */
  private confirm(count: number) {
    const sentAt = this.pendingAt[count - 1]
    if (sentAt) {
      const sample = Date.now() - sentAt
      this.rtt = this.rtt ? this.rtt * 0.8 + sample * 0.2 : sample
    }
    this.pending = this.pending.slice(count)
    this.pendingAt = this.pendingAt.slice(count)
  }

  /** Keeps the guess on screen over a line the shell hasn't finished drawing; drops it after HOLD_MS. */
  private hold() {
    if (this.holdTimer) return
    this.holdStarted = Date.now()
    this.holdTimer = setTimeout(() => this.holdExpired(), HOLD_MS)
  }

  private holdExpired() {
    this.holdTimer = undefined
    const now = Date.now()
    const drawing = now - this.lastOutputAt < QUIET_MS
    // Redraws arriving back to back (fast word jumps) never show a finished
    // line: wait for the shell to go quiet before deciding it disagrees.
    if (drawing && now - this.holdStarted < MAX_HOLD_MS) {
      this.holdTimer = setTimeout(() => this.holdExpired(), QUIET_MS)
      return
    }
    // Quiet now, so the line is finished: check it properly.
    if (!drawing && !this.reconciling && this.base && this.truth && this.match(this.truth, this.drawn ?? this.truth, true)) {
      return
    }
    // The shell settled and still disagrees: most likely about the first key
    // it hasn't confirmed. (Still drawing after MAX_HOLD_MS proves nothing.)
    const key = this.pending[0]
    this.reset()
    if (!drawing) this.distrust(key)
  }

  /** Stops guessing a shell-specific key. Returns false for keys every shell agrees on. */
  private distrust(data: string | undefined) {
    const key = KEYS[data ?? '']
    if (!key || !SHELL_SPECIFIC.has(key)) return false
    this.distrusted.add(key)
    return true
  }

  // ---- Helpers ----

  /** Reads the cursor's line from the buffer, or null where we don't predict. */
  private snapshot(): Base | null {
    const buffer = this.term.buffer.active
    if (buffer.type !== 'normal') return null // full-screen app
    const row = buffer.baseY + buffer.cursorY
    const line = buffer.getLine(row)
    if (!line || line.isWrapped || buffer.getLine(row + 1)?.isWrapped) return null

    const cells: Cell[] = []
    let cursor = -1
    for (let x = 0; x < this.term.cols; x++) {
      const cell = line.getCell(x)
      if (!cell) break
      const width = cell.getWidth()
      if (width === 0) continue // second half of a wide character
      if (x === buffer.cursorX) cursor = cells.length
      cells.push({ ch: cell.getChars() || ' ', width, sgr: sgrOf(cell) })
    }
    if (cursor < 0) return null // cursor on half a wide character, or past the edge
    trimEnd(cells)
    return { cells, cursor, row, start: this.promptEnd(cells, cursor, row) }
  }

  /** Where the user's input starts: just after the prompt. */
  private promptEnd(cells: Cell[], cursor: number, row: number) {
    const known = this.prompt
    if (known && known.row === row && known.start <= cursor && textOf(cells, 0, known.start) === known.text) {
      return known.start
    }
    let start = cursor
    for (let i = cursor - 1; i >= 1; i--) {
      if (cells[i]?.ch === ' ' && PROMPT_ENDS.has(cells[i - 1]?.ch ?? '')) {
        start = i + 1
        break
      }
    }
    this.prompt = { row, start, text: textOf(cells, 0, start) }
    return start
  }

  /** The shell's current colours, as one sequence. */
  private sgr() {
    return RESET + this.shellSgr.join('')
  }

  private trackSgr(text: string) {
    if (text.includes(RESET_SCREEN)) this.shellSgr = [] // full terminal reset
    for (const [sequence, params] of text.matchAll(SGR)) {
      const first = params!.split(/[;:]/)[0]
      if (first === '' || first === '0') this.shellSgr = []
      this.shellSgr.push(sequence)
    }
    if (this.shellSgr.length > MAX_SGR) this.shellSgr = this.shellSgr.slice(-MAX_SGR)
  }

  private forget() {
    clearTimeout(this.settleTimer)
    this.settleTimer = undefined
    clearTimeout(this.holdTimer)
    this.holdTimer = undefined
    this.truth = null
    this.unsettled = false
    this.base = null
    this.pending = []
    this.pendingAt = []
    this.drawn = null
    this.frozen = false
  }

  private write(data: string, after?: () => void) {
    this.inFlight += 1
    this.term.write(data, () => {
      this.inFlight -= 1
      after?.()
      if (this.inFlight === 0) this.drain()
    })
  }

  private armTimer() {
    this.timer ??= setTimeout(
      () => {
        this.timer = undefined
        const key = this.pending[0]
        this.reset()
        // A shell-specific key we got wrong; otherwise no answer at all (hidden
        // input, an app drawing its own screen): stop guessing until Enter.
        if (!this.distrust(key)) this.suspended = true
      },
      Math.min(MAX_CONFIRM_TIMEOUT_MS, Math.max(CONFIRM_TIMEOUT_MS, this.rtt * CONFIRM_RTTS)),
    )
  }

  private clearTimer() {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
