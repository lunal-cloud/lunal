import { chord, type Key } from './keys.js'
import { graphemes, width } from './text.js'

/** A box to type in: one line or several, with the keys a shell and an editor share. */
export class Editor {
  private chars: string[] = []
  private at = 0
  private undone: { chars: string[]; at: number }[] = []
  /** The column Up and Down aim for. */
  private column: number | null = null

  constructor(
    text = '',
    private readonly options: { multiline?: boolean } = {},
  ) {
    this.set(text)
  }

  get text() {
    return this.chars.join('')
  }

  /** What's before the cursor. */
  get before() {
    return this.chars.slice(0, this.at).join('')
  }

  set(text: string) {
    this.chars = graphemes(this.options.multiline ? text : text.replace(/\n+/g, ' '))
    this.at = this.chars.length
    this.column = null
  }

  private remember() {
    this.undone.push({ chars: this.chars, at: this.at })
    if (this.undone.length > 200) this.undone.shift()
  }

  insert(text: string) {
    this.remember()
    const added = graphemes(this.options.multiline ? text : text.replace(/\n+/g, ' '))
    this.chars = [...this.chars.slice(0, this.at), ...added, ...this.chars.slice(this.at)]
    this.at += added.length
    this.column = null
  }

  private remove(from: number, to: number) {
    if (from === to) return
    this.remember()
    this.chars = [...this.chars.slice(0, from), ...this.chars.slice(to)]
    this.at = from
  }

  /** Puts `text` in place of the last `count` characters before the cursor. */
  replaceBefore(count: number, text: string) {
    this.remove(this.at - count, this.at)
    this.insert(text)
  }

  private wordLeft() {
    let at = this.at
    while (at > 0 && /\s/.test(this.chars[at - 1]!)) at--
    while (at > 0 && !/\s/.test(this.chars[at - 1]!)) at--
    return at
  }

  private wordRight() {
    let at = this.at
    while (at < this.chars.length && /\s/.test(this.chars[at]!)) at++
    while (at < this.chars.length && !/\s/.test(this.chars[at]!)) at++
    return at
  }

  private lineStart(at = this.at) {
    while (at > 0 && this.chars[at - 1] !== '\n') at--
    return at
  }

  private lineEnd(at = this.at) {
    while (at < this.chars.length && this.chars[at] !== '\n') at++
    return at
  }

  /** The rows it takes at this width, and where the cursor is. */
  layout(columns: number): { rows: string[]; x: number; y: number; starts: number[] } {
    const rows: string[] = []
    const starts = [0]
    let row = ''
    let used = 0
    let x = 0
    let y = 0
    const place = (index: number) => {
      if (index === this.at) [x, y] = [used, rows.length]
    }
    this.chars.forEach((char, index) => {
      const wide = char === '\n' ? 0 : width(char)
      if (char !== '\n' && used + wide > columns - 1) {
        rows.push(row)
        starts.push(index)
        row = ''
        used = 0
      }
      place(index)
      if (char === '\n') {
        rows.push(row)
        starts.push(index + 1)
        row = ''
        used = 0
      } else {
        row += char
        used += wide
      }
    })
    place(this.chars.length)
    rows.push(row)
    return { rows, x, y, starts }
  }

  /** Up or down a row. False when there's none that way. */
  private vertical(by: number, columns: number) {
    const { rows, x, y, starts } = this.layout(columns)
    const target = y + by
    if (target < 0 || target >= rows.length) return false
    this.column ??= x
    let at = starts[target]!
    let used = 0
    for (const char of graphemes(rows[target]!)) {
      if (used >= this.column) break
      used += width(char)
      at++
    }
    this.at = at
    return true
  }

  /** Handles a key. False if it isn't one for typing, for whoever is next. */
  key(event: Key, columns = 80): boolean {
    const name = chord(event)
    const column = this.column
    this.column = null
    switch (name) {
      case 'left':
      case 'ctrl+b':
        this.at = Math.max(0, this.at - 1)
        return true
      case 'right':
      case 'ctrl+f':
        this.at = Math.min(this.chars.length, this.at + 1)
        return true
      case 'up':
      case 'down':
        if (!this.options.multiline) return false
        this.column = column
        return this.vertical(name === 'up' ? -1 : 1, columns)
      case 'alt+left':
      case 'ctrl+left':
      case 'alt+b':
        this.at = this.wordLeft()
        return true
      case 'alt+right':
      case 'ctrl+right':
      case 'alt+f':
        this.at = this.wordRight()
        return true
      case 'home':
      case 'ctrl+a':
        this.at = this.lineStart()
        return true
      case 'end':
      case 'ctrl+e':
        this.at = this.lineEnd()
        return true
      case 'backspace':
      case 'shift+backspace':
        this.remove(Math.max(0, this.at - 1), this.at)
        return true
      case 'delete':
      case 'ctrl+d': {
        const at = this.at
        this.remove(at, Math.min(this.chars.length, at + 1))
        return true
      }
      case 'alt+backspace':
      case 'ctrl+backspace':
      case 'ctrl+w':
        this.remove(this.wordLeft(), this.at)
        return true
      case 'alt+d': {
        this.remove(this.at, this.wordRight())
        return true
      }
      case 'ctrl+u':
        this.remove(this.lineStart(), this.at)
        return true
      case 'ctrl+z': {
        const last = this.undone.pop()
        if (last) [this.chars, this.at] = [last.chars, last.at]
        return true
      }
      case 'shift+enter':
      case 'alt+enter':
      case 'ctrl+j':
        if (!this.options.multiline) return false
        this.insert('\n')
        return true
    }
    if (event.text && !event.ctrl && !event.alt) {
      this.insert(event.text)
      return true
    }
    return false
  }
}
