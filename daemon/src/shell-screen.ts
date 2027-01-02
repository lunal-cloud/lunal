import { randomBytes } from 'node:crypto'
import { historyOf, screenOf, unfinishedAt, type SavedTerminal, type TerminalPlace } from '@lunal/shared'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal as Screen } from '@xterm/headless'

/** Lines kept above the screen, as many as the browser keeps. */
const SCROLLBACK = 5000
/** Recent output kept as it was printed, for a browser that missed a little of it. */
const MAX_RECENT_BYTES = 512 * 1024
/** The most a saved screen takes: the oldest lines go first. */
const MAX_SCREEN_LENGTH = 512 * 1024

const EMPTY = new Uint8Array()

/**
 * What a shell shows, kept in step with its output: its screen (xterm.js
 * without a display), how much it has printed, and its recent output. So a
 * browser coming back gets what it missed, or the screen exactly as it is now
 * (shared/src/terminal-stream.ts).
 */
export class ShellScreen {
  /** This shell's name among all that ever had its id. */
  readonly stream = randomBytes(6).toString('base64url')
  /** How many bytes it has printed. */
  at = 0

  private readonly screen: Screen
  private recent: Uint8Array[] = []
  private recentBytes = 0
  /** Where its size last changed: what was printed before was for the old one. */
  private sizedAt = 0
  /** A sequence or character still arriving, not on the screen yet. */
  private rest = EMPTY
  private title = ''

  constructor(cols: number, rows: number) {
    this.screen = new Screen({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true, logLevel: 'off' })
    // Emoji take two cells, as programs count them. The browser's has the same (web/src/lib/terminalPool.ts).
    this.screen.loadAddon(new Unicode11Addon())
    this.screen.unicode.activeVersion = '11'
    this.screen.onTitleChange((title) => (this.title = title))
  }

  get cols() {
    return this.screen.cols
  }

  get rows() {
    return this.screen.rows
  }

  print(chunk: Uint8Array) {
    this.at += chunk.length
    this.recent.push(chunk)
    this.recentBytes += chunk.length
    while (this.recentBytes > MAX_RECENT_BYTES && this.recent.length > 1) this.recentBytes -= this.recent.shift()!.length

    const bytes = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk
    const end = unfinishedAt(bytes)
    this.rest = end < bytes.length ? bytes.slice(end) : EMPTY
    this.draw(end < bytes.length ? bytes.subarray(0, end) : bytes)
  }

  /** Drawn at once, not in xterm's own time: the screen is always as of `at`, and a flood slows its shell down instead of piling up here. */
  private draw(bytes: Uint8Array) {
    if (bytes.length) (this.screen as unknown as { _core: { writeSync(data: Uint8Array): void } })._core.writeSync(bytes)
  }

  resize(cols: number, rows: number) {
    if (cols === this.cols && rows === this.rows) return
    this.screen.resize(cols, rows)
    this.sizedAt = this.at
  }

  /** What was printed after `place`, for a browser of this size. Null when that's not all kept, or was for another size. */
  since({ stream, at }: TerminalPlace, cols: number, rows: number): Uint8Array | null {
    if (stream !== this.stream || at > this.at || at < this.sizedAt || at < this.at - this.recentBytes) return null
    if (cols !== this.cols || rows !== this.rows) return null
    return Buffer.concat(this.recent).subarray(this.recentBytes - (this.at - at))
  }

  /** The screen as it is now, and the lines above it. */
  save(): Uint8Array {
    const screen = screenOf(this.screen as SavedTerminal, { scrollback: SCROLLBACK, maxLength: MAX_SCREEN_LENGTH, title: this.title })
    return Buffer.concat([Buffer.from(screen), this.rest])
  }

  /** What a plain shell last showed, in at most about `max` bytes, to put above a new one. */
  history(max: number): Uint8Array {
    return Buffer.from(historyOf(this.screen as SavedTerminal, max))
  }

  /** The last `lines` lines, as text. */
  text(lines: number) {
    const buffer = this.screen.buffer.active
    const text: string[] = []
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row)
      if (!line) continue
      // A line too long for the screen goes on in the next row.
      const wrapsOn = buffer.getLine(row + 1)?.isWrapped === true
      const part = line.translateToString(!wrapsOn)
      if (line.isWrapped && text.length) text[text.length - 1] += part
      else text.push(part)
    }
    while (text.length && !text.at(-1)!.trim()) text.pop()
    return text.slice(-lines).join('\n')
  }

  dispose() {
    this.screen.dispose()
  }
}
