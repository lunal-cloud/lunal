/*
 * A shell's output as a numbered stream, so a browser that was away can say
 * where it was and get only what it missed.
 *
 * The sandbox's daemon counts every byte a shell prints and keeps the shell's
 * screen (xterm.js without a display, fed the same bytes). A browser says
 * what it has drawn (`TerminalPlace`) and is answered, in order with the
 * output, by a `screen` message and the bytes to draw:
 *
 *   the output from there on, when it's still kept: its screen stays as it is
 *   else (`reset`) the screen as it is now (`screenOf`), in place of what it has
 *
 * Keystrokes are numbered too, per browser. Each answer says the last one the
 * shell got (`typed`), so the browser sends again exactly those a dropped
 * connection lost.
 */

/** A place in a shell's output. */
export interface TerminalPlace {
  /** The shell it's in: a new one (the old exited, or its sandbox restarted) has another name. */
  stream: string
  /** How many bytes of its output came before. */
  at: number
}

/** Where a shell is, and what to draw to get there. */
export interface TerminalState extends TerminalPlace {
  /** `data` is the whole screen, as of `at`. Otherwise it's the output from `at` on. */
  reset: boolean
  cols: number
  rows: number
  /** The number of the last keystrokes the shell got from the browser that asked. */
  typed: number
}

const ESC = 0x1b
const BEL = 0x07
/** Nothing real is longer: past this it's let through as it is. */
const MAX_UNFINISHED = 1024 * 1024

/** Whether the escape sequence at `from` ends in `bytes`. */
const ends = (bytes: Uint8Array, from: number) => {
  const kind = bytes[from + 1]
  if (kind === undefined) return false
  // CSI: everything up to a final byte.
  if (kind === 0x5b) {
    for (let i = from + 2; i < bytes.length; i++) if (bytes[i]! >= 0x40 && bytes[i]! <= 0x7e) return true
    return false
  }
  // OSC, DCS, APC, PM, SOS: text up to BEL or ESC \ (any other ESC also ends it).
  if (kind === 0x5d || kind === 0x50 || kind === 0x5f || kind === 0x5e || kind === 0x58) {
    for (let i = from + 2; i < bytes.length; i++) {
      if (bytes[i] === BEL) return true
      if (bytes[i] === ESC) return i + 1 < bytes.length
    }
    return false
  }
  // ESC ( B and the like take one more byte.
  if (kind >= 0x20 && kind <= 0x2f) return from + 2 < bytes.length
  return true
}

/**
 * Where an escape sequence or a character that hasn't all arrived starts at
 * the end of `bytes`, or its length when it ends cleanly. A screen is only
 * ever saved at a clean end: half a sequence can't be drawn.
 */
export const unfinishedAt = (bytes: Uint8Array): number => {
  const whole = bytes.length
  let last = bytes.lastIndexOf(ESC)
  // A lone ESC at the end may be closing a longer sequence (ESC \): what counts is where that one starts.
  if (last === whole - 1 && last > 0) {
    const before = bytes.lastIndexOf(ESC, last - 1)
    if (before >= 0 && !ends(bytes.subarray(0, last), before)) last = before
  }
  if (last >= 0 && !ends(bytes, last)) return whole - last > MAX_UNFINISHED ? whole : last
  // UTF-8: a first byte says how many follow.
  for (let back = 1; back <= 3 && back <= whole; back++) {
    const byte = bytes[whole - back]!
    if (byte < 0x80) break
    if (byte < 0xc0) continue
    return (byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2) > back ? whole - back : whole
  }
  return whole
}

/*
 * Saving a screen. It reads xterm.js's own internals where its API doesn't
 * reach: `daemon/test/shell-screen.test.ts` compares every cell and mode after
 * random output, and fails if an update moves them.
 */

interface Attributes {
  fg: number
  bg: number
  /** Left from another cell unless `hasExtendedAttrs`. */
  extended: { ext: number; urlId: number; underlineColor: number; /** Without what a link adds. */ _ext: number }
  hasExtendedAttrs(): number
  isBold(): number
  isDim(): number
  isItalic(): number
  isBlink(): number
  isInverse(): number
  isInvisible(): number
  isStrikethrough(): number
  isOverline(): number
  isFgRGB(): boolean
  isFgPalette(): boolean
  getFgColor(): number
  isBgRGB(): boolean
  isBgPalette(): boolean
  getBgColor(): number
}

interface Cell extends Attributes {
  getChars(): string
  getWidth(): number
}

interface Line {
  isWrapped: boolean
  getCell(column: number, cell?: unknown): unknown
}

interface ScreenBuffer {
  length: number
  cursorX: number
  cursorY: number
  baseY: number
  getLine(row: number): Line | undefined
  getNullCell(): unknown
}

/** An xterm.js terminal, or its headless build's. */
export interface SavedTerminal {
  cols: number
  rows: number
  buffer: { active: { type: string }; normal: ScreenBuffer; alternate: ScreenBuffer }
  modes: {
    applicationCursorKeysMode: boolean
    applicationKeypadMode: boolean
    bracketedPasteMode: boolean
    insertMode: boolean
    mouseTrackingMode: string
    originMode: boolean
    reverseWraparoundMode: boolean
    sendFocusMode: boolean
    wraparoundMode: boolean
  }
}

/** The rows that scroll. */
interface Region {
  scrollTop: number
  scrollBottom: number
}

interface Internals {
  coreService: {
    isCursorHidden: boolean
    decPrivateModes: { cursorStyle?: string; cursorBlink?: boolean; synchronizedOutput?: boolean }
  }
  coreMouseService: { activeEncoding: string }
  buffer: Region & { ybase: number; savedX: number; savedY: number; savedCurAttrData: Attributes }
  _bufferService: { buffers: { normal: Region & { savedCurAttrData: Attributes } } }
  _charsetService: { glevel: number; _charsets: (Record<string, string> | undefined)[] }
  _inputHandler: { _curAttrData: Attributes }
  _oscLinkService: { getLinkData(id: number): { id?: string; uri: string } | undefined }
}

const internalsOf = (term: SavedTerminal) => (term as unknown as { _core: Internals })._core

/** Where xterm.js packs how a color is given: both bits for RGB, one for a palette's. */
const COLOR_MODE = 0x3000000
/** …with the color itself. */
const COLOR = 0x3ffffff
const PALETTE_256 = 0x2000000
const UNDERLINED = 0x10000000

const rgb = (color: number) => `2;${(color >>> 16) & 255};${(color >>> 8) & 255};${color & 255}`
/** A palette color. The first 16 by their own codes only if they were given so: bold brightens just those. */
const colorOf = (packed: number, color: number, base: number, bright: number) =>
  (packed & COLOR_MODE) === PALETTE_256 ? `${base + 8};5;${color}` : color < 8 ? `${base + color}` : `${bright + color - 8}`

/** The SGR sequence for a cell's colors and style, whatever came before. `extended`: its underline is its own. */
const styleOf = (cell: Attributes, extended: boolean) => {
  let style = '\x1b[0'
  if (cell.isBold()) style += ';1'
  if (cell.isDim()) style += ';2'
  if (cell.isItalic()) style += ';3'
  const under = (extended && (cell.extended._ext >>> 26) & 7) || (cell.fg & UNDERLINED ? 1 : 0)
  if (under) style += under > 1 ? `;4:${under}` : ';4'
  if (cell.isBlink()) style += ';5'
  if (cell.isInverse()) style += ';7'
  if (cell.isInvisible()) style += ';8'
  if (cell.isStrikethrough()) style += ';9'
  if (cell.isOverline()) style += ';53'
  if (cell.isFgRGB()) style += `;38;${rgb(cell.getFgColor())}`
  else if (cell.isFgPalette()) style += `;${colorOf(cell.fg, cell.getFgColor(), 30, 90)}`
  if (cell.isBgRGB()) style += `;48;${rgb(cell.getBgColor())}`
  else if (cell.isBgPalette()) style += `;${colorOf(cell.bg, cell.getBgColor(), 40, 100)}`
  // Kept also while nothing's underlined.
  const { underlineColor } = cell.extended
  if (extended && underlineColor & COLOR_MODE)
    style += (underlineColor & COLOR_MODE) === COLOR_MODE ? `;58;${rgb(underlineColor)}` : `;58;5;${underlineColor & 255}`
  return `${style}m`
}

const isBlankBackground = (cell: Cell) => !(cell.bg & COLOR_MODE)

/** Writes rows out so an empty terminal of the same size ends up with the same ones. */
class RowWriter {
  out = ''
  private readonly cell: Cell
  /** What the terminal writes in by now. */
  private fg = 0
  private bg = 0
  private ext = 0
  private link = 0

  constructor(
    private readonly core: Internals,
    private readonly buffer: ScreenBuffer,
    private readonly cols: number,
  ) {
    this.cell = buffer.getNullCell() as Cell
  }

  /** `pen`: not a cell's, but what the terminal writes in, or kept to write in again. */
  style(cell: Attributes, pen = false) {
    const extended = pen || !!cell.hasExtendedAttrs()
    const ext = extended ? cell.extended.ext : 0
    if (cell.fg !== this.fg || cell.bg !== this.bg || ext !== this.ext) {
      this.out += styleOf(cell, extended)
      this.fg = cell.fg
      this.bg = cell.bg
      this.ext = ext
    }
    const link = extended ? cell.extended.urlId : 0
    if (link === this.link) return
    const data = link ? this.core._oscLinkService.getLinkData(link) : undefined
    this.out += `\x1b]8;${data?.id ? `id=${data.id}` : ''};${data?.uri ?? ''}\x07`
    this.link = link
  }

  plain() {
    if (this.link) this.out += '\x1b]8;;\x07'
    if (this.fg || this.bg || this.ext) this.out += '\x1b[0m'
    this.fg = this.bg = this.ext = this.link = 0
  }

  /** Rows `from` to `to`, leaving the cursor somewhere in the last. */
  rows(from: number, to: number) {
    let filled = false
    for (let row = from; row <= to; row++) {
      const line = this.buffer.getLine(row)
      if (!line) continue
      const end = this.cells(line, 0, filled)
      filled = false
      if (row === to) break
      const next = this.buffer.getLine(row + 1)
      if (next?.isWrapped) filled = this.wrap(line, next, end)
      else {
        // In plain: a new line scrolled in takes the background.
        this.plain()
        this.out += '\r\n'
      }
    }
    this.plain()
  }

  /** One row's cells. `filled`: it isn't empty now but in some color. Returns where the cursor is after: the row's length when its last one was written. */
  private cells(line: Line, from = 0, filled = false) {
    const { cell, cols } = this
    let column = from
    /** Where the cursor is. */
    let at = from
    while (column < cols) {
      line.getCell(column, cell)
      const width = cell.getWidth()
      const chars = cell.getChars()
      if (chars) {
        if (column > at) this.out += `\x1b[${column - at}C`
        this.style(cell)
        this.out += chars
        column += width || 1
        at = column
        continue
      }
      if (!filled && isBlankBackground(cell)) {
        column++
        continue
      }
      // Erased in a color: erased again, a run at a time.
      if (column > at) this.out += `\x1b[${column - at}C`
      at = column
      const { bg } = cell
      if (isBlankBackground(cell)) this.plain()
      else this.style(cell)
      do line.getCell(++column, cell)
      while (column < cols && !cell.getChars() && cell.getWidth() && cell.bg === bg)
      this.out += `\x1b[${column - at}X`
    }
    return at
  }

  /**
   * On to a row that's the same line, gone past the edge: written past it
   * again, so it still reflows as one. Returns whether that row may have come in
   * filled with a color: one scrolled in takes the background written in.
   */
  private wrap(line: Line, next: Line, end: number) {
    next.getCell(0, this.cell)
    const width = this.cell.getChars() ? this.cell.getWidth() : 0
    const background = this.cell.bg & COLOR
    const colored = (this.bg & COLOR_MODE) !== 0 || background !== 0
    if (end === this.cols && width) return colored
    // A wide character with one column left goes to the next row by itself, and leaves that one in its own background.
    if (end === this.cols - 1 && width === 2) {
      line.getCell(end, this.cell)
      if ((this.cell.bg & COLOR) === background) return colored
    }
    // Nothing there to push it over the edge: something is written, and erased again.
    this.plain()
    this.out += `${'-'.repeat(this.cols - end + 1)}\x1b[D\x1b[X\x1b[A\r${end ? `\x1b[${end}C` : ''}`
    if (end < this.cols) {
      this.out += `\x1b[${this.cols - end}X`
      this.cells(line, end)
    }
    this.plain()
    this.out += '\r\x1b[B'
    return false
  }

  /** The rows that scroll, when not all. It moves the cursor. */
  region({ scrollTop, scrollBottom }: Region, rows: number) {
    if (scrollTop !== 0 || scrollBottom !== rows - 1) this.out += `\x1b[${scrollTop + 1};${scrollBottom + 1}r`
  }

  /** Puts the cursor at a column and row (from 0) of the screen. Past the last column: it's there once that's written. */
  cursor(x: number, y: number, top = 0) {
    if (x < this.cols) return void (this.out += `\x1b[${y - top + 1};${x + 1}H`)
    const line = this.buffer.getLine(this.buffer.baseY + y)
    let column = this.cols - 1
    line?.getCell(column, this.cell)
    if (!this.cell.getWidth()) line?.getCell(--column, this.cell)
    this.out += `\x1b[${y - top + 1};${column + 1}H`
    if (!this.cell.getChars()) return
    this.style(this.cell)
    this.out += this.cell.getChars()
  }
}

const MOUSE: Record<string, number> = { x10: 9, vt200: 1000, drag: 1002, any: 1003 }
const CURSOR_STYLES: Record<string, number> = { block: 2, underline: 4, bar: 6 }

const screenWith = (term: SavedTerminal, scrollback: number, title: string) => {
  const core = internalsOf(term)
  const { normal, alternate } = term.buffer
  const full = term.buffer.active.type === 'alternate'

  const shell = new RowWriter(core, normal, term.cols)
  shell.rows(Math.max(0, normal.baseY - scrollback), normal.baseY + term.rows - 1)
  let now = shell
  if (full) {
    // Going full screen keeps the cursor and its colors, for when the app's gone.
    shell.region(core._bufferService.buffers.normal, term.rows)
    shell.cursor(normal.cursorX, normal.cursorY)
    shell.style(core._bufferService.buffers.normal.savedCurAttrData, true)
    now = new RowWriter(core, alternate, term.cols)
    now.out = `${shell.out}\x1b[?1049h\x1b]8;;\x07\x1b[0m\x1b[2J\x1b[H`
    now.rows(0, term.rows - 1)
  }

  const { buffer } = core
  const { cursorX, cursorY } = full ? alternate : normal
  // A place kept to go back to (ESC 7).
  const pen = buffer.savedCurAttrData
  if (buffer.savedX || buffer.savedY || pen.fg || pen.bg) {
    now.cursor(Math.min(buffer.savedX, term.cols - 1), Math.max(0, Math.min(term.rows - 1, buffer.savedY - buffer.ybase)))
    now.style(pen, true)
    now.out += '\x1b7'
  }
  now.region(buffer, term.rows)
  if (term.modes.originMode) now.out += '\x1b[?6h'
  now.cursor(cursorX, cursorY, term.modes.originMode ? buffer.scrollTop : 0)
  now.style(core._inputHandler._curAttrData, true)

  let { out } = now
  if (title) out += `\x1b]0;${title}\x07`
  const { modes } = term
  if (modes.applicationCursorKeysMode) out += '\x1b[?1h'
  if (modes.applicationKeypadMode) out += '\x1b='
  if (modes.bracketedPasteMode) out += '\x1b[?2004h'
  if (modes.insertMode) out += '\x1b[4h'
  if (modes.reverseWraparoundMode) out += '\x1b[?45h'
  if (modes.sendFocusMode) out += '\x1b[?1004h'
  if (!modes.wraparoundMode) out += '\x1b[?7l'
  if (MOUSE[modes.mouseTrackingMode]) out += `\x1b[?${MOUSE[modes.mouseTrackingMode]}h`
  if (core.coreMouseService.activeEncoding === 'SGR') out += '\x1b[?1006h'
  if (core.coreMouseService.activeEncoding === 'SGR_PIXELS') out += '\x1b[?1016h'
  const { cursorStyle, cursorBlink, synchronizedOutput } = core.coreService.decPrivateModes
  if (cursorStyle) out += `\x1b[${CURSOR_STYLES[cursorStyle]! - (cursorBlink ? 1 : 0)} q`
  if (core.coreService.isCursorHidden) out += '\x1b[?25l'
  // Line drawing, caught between turning it on and off again.
  const { glevel, _charsets } = core._charsetService
  if (_charsets[0]?.q === '─') out += '\x1b(0'
  if (_charsets[1]?.q === '─') out += '\x1b)0'
  if (glevel === 1) out += '\x0e'
  // In the middle of a frame: the rest of it is on its way.
  if (synchronizedOutput) out += '\x1b[?2026h'
  return out
}

/** Less of the lines above the screen until it fits. */
const fitted = (scrollback: number, max: number, make: (scrollback: number) => string) => {
  for (;;) {
    const out = make(scrollback)
    if (out.length <= max || !scrollback) return out
    scrollback = Math.floor(scrollback / 2)
  }
}

/**
 * A terminal's screen, and up to `scrollback` lines above it: what to write to
 * an empty one of the same size for it to look and work the same. The terminal
 * must be at a clean end (`unfinishedAt`).
 */
export const screenOf = (
  term: SavedTerminal,
  { scrollback, maxLength = Infinity, title = '' }: { scrollback: number; maxLength?: number; title?: string },
) => fitted(scrollback, maxLength, (lines) => screenWith(term, lines, title))

/** What a plain shell last showed, in at most `maxLength` characters: no full-screen app and no modes, to put above a new shell. */
export const historyOf = (term: SavedTerminal, maxLength: number) => {
  const { normal } = term.buffer
  const cell = normal.getNullCell() as Cell
  let last = normal.baseY + normal.cursorY
  for (let row = normal.length - 1; row > last; row--)
    for (let column = 0; column < term.cols; column++) {
      normal.getLine(row)?.getCell(column, cell)
      if (cell.getChars()) last = row
    }
  const out = fitted(1000, maxLength, (lines) => {
    const writer = new RowWriter(internalsOf(term), normal, term.cols)
    writer.rows(Math.max(0, last - term.rows - lines), last)
    return writer.out
  })
  return out.length <= maxLength ? out : ''
}
