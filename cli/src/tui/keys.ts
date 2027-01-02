/*
 * What the terminal sends for keys, pastes and the mouse, as events. Reads the
 * old codes every terminal has, and the newer ones (CSI u) that tell
 * Shift+Enter from Enter and Esc from the start of something else.
 */

export interface Key {
  type: 'key'
  /** "a", "enter", "esc", "up", "pagedown"… */
  name: string
  /** What it types, when it types something. */
  text?: string
  ctrl: boolean
  alt: boolean
  shift: boolean
}
export type InputEvent =
  | Key
  | { type: 'paste'; text: string }
  | { type: 'mouse'; action: 'press' | 'up' | 'down'; x: number; y: number }
  | { type: 'background'; answer: string }

const key = (name: string, mods: Partial<Omit<Key, 'type' | 'name'>> = {}): Key => ({
  type: 'key',
  name,
  ctrl: false,
  alt: false,
  shift: false,
  ...mods,
})

const LETTERS: Record<string, string> = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  H: 'home',
  F: 'end',
  P: 'f1',
  Q: 'f2',
  R: 'f3',
  S: 'f4',
  Z: 'tab',
}
const TILDES: Record<string, string> = { 1: 'home', 2: 'insert', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end' }
const CODES: Record<number, string> = { 9: 'tab', 13: 'enter', 27: 'esc', 32: 'space', 127: 'backspace', 57414: 'enter' }

/** Modifiers as terminals count them: 1 + shift, alt, ctrl. */
const mods = (code: string | undefined) => {
  const bits = Number(code?.split(':')[0] || 1) - 1
  // Cmd (8), where a terminal passes it on, works as Ctrl.
  return { shift: !!(bits & 1), alt: !!(bits & 2), ctrl: !!(bits & 4) || !!(bits & 8) }
}

const csi = (params: string, final: string): InputEvent | null => {
  const mouse = /^<(\d+);(\d+);(\d+)$/.exec(params)
  if (mouse) {
    const button = Number(mouse[1])
    const at = { x: Number(mouse[2]) - 1, y: Number(mouse[3]) - 1 }
    if (button & 64) return { type: 'mouse', action: button & 1 ? 'down' : 'up', ...at }
    return final === 'M' && (button & 3) === 0 && !(button & 32) ? { type: 'mouse', action: 'press', ...at } : null
  }
  const parts = params.split(';')
  if (final === 'u' || (final === '~' && parts[0] === '27')) {
    const code = Number((final === 'u' ? parts[0] : parts[2])?.split(':')[0])
    const held = mods(parts[1])
    const name = CODES[code]
    if (name) return key(name, { ...held, text: name === 'space' ? ' ' : undefined })
    if (!code || (code >= 57344 && code <= 63743)) return null
    const char = String.fromCodePoint(code)
    const typed = held.shift ? char.toUpperCase() : char
    return key(char.toLowerCase(), { ...held, text: held.ctrl || held.alt ? undefined : typed })
  }
  const name = final === '~' ? TILDES[parts[0]!] : LETTERS[final]
  if (!name) return null
  return key(name, final === 'Z' ? { shift: true } : mods(parts[1]))
}

const control = (char: string): Key => {
  if (char === '\r') return key('enter')
  if (char === '\n') return key('j', { ctrl: true })
  if (char === '\t') return key('tab')
  if (char === '\x7f' || char === '\b') return key('backspace')
  if (char === '\x00') return key('space', { ctrl: true })
  if (char === '\x1f') return key('/', { ctrl: true })
  return key(String.fromCharCode(char.charCodeAt(0) + 96), { ctrl: true })
}

const PASTE_END = '\x1b[201~'

export class KeyReader {
  private rest = ''
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly emit: (event: InputEvent) => void) {}

  feed(text: string) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.rest += text
    while (this.rest && this.next());
    // What's left is the start of a code, or Esc by itself: a code's end comes at once.
    if (this.rest && !this.rest.startsWith('\x1b[200~')) this.timer = setTimeout(() => this.giveUp(), 40)
  }

  private giveUp() {
    const left = this.rest
    this.rest = ''
    this.emit(key('esc'))
    if (left.length > 1) this.feed(left.slice(1))
  }

  private take(length: number, event: InputEvent | null) {
    this.rest = this.rest.slice(length)
    if (event) this.emit(event)
    return true
  }

  /** Reads one event off the front; false when there isn't a whole one yet. */
  private next(): boolean {
    const text = this.rest
    if (text[0] !== '\x1b') {
      if (text < ' ' || text[0] === '\x7f') return this.take(1, control(text[0]!))
      // eslint-disable-next-line no-control-regex
      const run = /^[^\x00-\x1f\x7f]+/.exec(text)![0]
      // Several characters at once weren't typed by hand, except one made of several (an emoji, an accent).
      const chars = [...run]
      if (chars.length > 8) return this.take(run.length, { type: 'paste', text: run })
      const char = chars[0]!
      return this.take(char.length, key(char === ' ' ? 'space' : char.toLowerCase(), { text: char, shift: char !== char.toLowerCase() }))
    }
    if (text.startsWith('\x1b[200~')) {
      const end = text.indexOf(PASTE_END)
      if (end < 0) return false
      return this.take(end + PASTE_END.length, { type: 'paste', text: text.slice(6, end).replace(/\r\n?/g, '\n') })
    }
    if (text.length === 1) return false
    if (text[1] === '[') {
      const match = /^\x1b\[([0-?]*)[ -/]*([@-~])/.exec(text)
      return match ? this.take(match[0].length, csi(match[1]!, match[2]!)) : false
    }
    if (text[1] === 'O') {
      if (text.length < 3) return false
      const name = LETTERS[text[2]!]
      return this.take(3, name ? key(name) : null)
    }
    if (text[1] === ']' || text[1] === 'P') {
      const match = /^\x1b[\]P]([^\x07\x1b]*)(?:\x07|\x1b\\)/.exec(text)
      if (!match) return false
      const answer = /^11;rgb:(.+)$/.exec(match[1]!)?.[1]
      return this.take(match[0].length, answer ? { type: 'background', answer } : null)
    }
    if (text[1] === '\x1b') return this.take(1, key('esc'))
    // Esc then a key: Alt with it.
    const char = [...text.slice(1)][0]!
    const plain = char < ' ' || char === '\x7f' ? control(char) : key(char.toLowerCase(), { shift: char !== char.toLowerCase() })
    return this.take(1 + char.length, { ...plain, alt: true, text: undefined })
  }
}

/** "ctrl+k", "shift+enter", "a": how the app names a key. */
export const chord = (event: Key) =>
  `${event.ctrl ? 'ctrl+' : ''}${event.alt ? 'alt+' : ''}${event.shift && (event.name.length > 1 || event.ctrl || event.alt) ? 'shift+' : ''}${event.name}`
