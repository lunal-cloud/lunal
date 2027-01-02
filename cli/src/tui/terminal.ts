import { KeyReader, type InputEvent } from './keys.js'
import { printable } from './text.js'

/*
 * The terminal itself: takes it over (its second screen, every key), draws by
 * sending only the lines that changed, and gives it back as it was however the
 * app ends.
 */

export interface Frame {
  lines: string[]
  /** Where the text cursor shows; hidden when left out. */
  cursor?: { x: number; y: number }
}

const ENTER = '\x1b[?1049h\x1b[?2004h\x1b[>1u\x1b[?25l'
const MOUSE_ON = '\x1b[?1000h\x1b[?1006h'
const MOUSE_OFF = '\x1b[?1006l\x1b[?1000l'
const LEAVE = `${MOUSE_OFF}\x1b[<u\x1b[?2004l\x1b[?25h\x1b[0m\x1b[?1049l`
/** What a program in a task's terminal may have left on. */
const TIDY = '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1l\x1b>\x1b[?2004l\x1b[?1049l\x1b[<u\x1b[?25h\x1b[0m\x1b[0 q'

export class Terminal {
  private shown: string[] = []
  private active = false
  private mouse = true
  private reader: KeyReader
  /** Takes what's typed as it comes, in place of the app (a task's terminal). */
  private raw: ((bytes: Buffer) => void) | null = null
  /** A character split between two reads. */
  private decoder = new TextDecoder()

  constructor(
    onInput: (event: InputEvent) => void,
    private readonly onResize: () => void,
  ) {
    this.reader = new KeyReader(onInput)
  }

  get columns() {
    return process.stdout.columns || 80
  }

  get rows() {
    return process.stdout.rows || 24
  }

  private onData = (bytes: Buffer) => {
    if (this.raw) this.raw(bytes)
    else this.reader.feed(this.decoder.decode(bytes, { stream: true }))
  }

  private resized = () => {
    this.shown = []
    this.onResize()
  }

  start() {
    process.stdin.setRawMode(true)
    process.stdin.on('data', this.onData)
    process.stdin.resume()
    process.stdout.on('resize', this.resized)
    this.takeScreen()
    // Light or dark? Most terminals answer.
    process.stdout.write('\x1b]11;?\x1b\\')
  }

  private takeScreen() {
    this.active = true
    this.shown = []
    process.stdout.write(ENTER + (this.mouse ? MOUSE_ON : ''))
  }

  stop() {
    if (this.active) process.stdout.write(LEAVE)
    this.active = false
    process.stdin.off('data', this.onData)
    process.stdout.off('resize', this.resized)
    if (process.stdin.isTTY) process.stdin.setRawMode(false)
    process.stdin.pause()
  }

  setMouse(on: boolean) {
    this.mouse = on
    if (this.active) process.stdout.write(on ? MOUSE_ON : MOUSE_OFF)
  }

  get mouseOn() {
    return this.mouse
  }

  /** Hands the terminal to another program (an editor, an agent's sign-in) until it's done. */
  async lend<T>(use: () => Promise<T>): Promise<T> {
    process.stdout.write(LEAVE)
    this.active = false
    process.stdin.off('data', this.onData)
    process.stdin.setRawMode(false)
    process.stdin.pause()
    try {
      return await use()
    } finally {
      process.stdin.setRawMode(true)
      process.stdin.on('data', this.onData)
      process.stdin.resume()
      this.takeScreen()
      this.onResize()
    }
  }

  /** Gives every key to `onBytes`, and the first screen to whatever it prints, until the returned function is called. */
  passThrough(onBytes: (bytes: Buffer) => void) {
    process.stdout.write(LEAVE)
    this.active = false
    this.raw = onBytes
    return () => {
      this.raw = null
      process.stdout.write(TIDY)
      this.takeScreen()
      this.onResize()
    }
  }

  draw({ lines, cursor }: Frame) {
    if (!this.active) return
    let out = ''
    const rows = this.rows
    for (let row = 0; row < rows; row++) {
      const line = lines[row] ?? ''
      if (this.shown[row] === line) continue
      this.shown[row] = line
      out += `\x1b[${row + 1};1H${printable(line)}\x1b[0m\x1b[K`
    }
    const place = cursor ? `\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25h` : ''
    if (!out && place === this.placed) return
    this.placed = place
    // Shown all at once (synchronized output), with the cursor out of the way while it's drawn.
    process.stdout.write(`\x1b[?2026h\x1b[?25l${out}${place}\x1b[?2026l`)
  }
  private placed = ''

  bell(times = 1) {
    for (let i = 0; i < times; i++) setTimeout(() => process.stdout.write('\x07'), i * 220)
  }

  /** Puts text on the clipboard of whoever is looking, over SSH too. */
  copy(text: string) {
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`)
  }

  title(text: string) {
    // eslint-disable-next-line no-control-regex
    process.stdout.write(`\x1b]0;${text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')}\x07`)
  }
}
