import { Editor } from '../tui/editor.js'
import { chord, type Key } from '../tui/keys.js'
import { bold, dim, pink, selected } from '../tui/style.js'
import { between, clip, cut, fit, oneLine, width } from '../tui/text.js'
import { clipboardPicture, looksLikePicture, readAttachment, type Attachment } from './system.js'

export interface SlashCommand {
  name: string
  about?: string
  /** One of Lunal's: runs here. The agent's own are sent to it. */
  run?: (rest: string) => void
}

export interface ComposerOptions {
  placeholder: () => string
  commands: () => SlashCommand[]
  /** The task's files, for "@". Undefined while they load. */
  files?: () => string[] | undefined
  onSend: (text: string, files: Attachment[], now: boolean) => void
  /** They're typing: what it needs can be got ready. */
  onType?: (text: string) => void
  onError: (message: string) => void
  draw: () => void
}

interface Suggestion {
  label: string
  about?: string
  take: () => void
}

/** How many suggestions show at once. */
const SHOWN = 8

/** The message box: several lines, files with it, "/" for commands and "@" for the task's files. */
export class Composer {
  editor = new Editor('', { multiline: true })
  attachments: Attachment[] = []
  private sent: string[] = []
  /** Where Up has gone in what was sent; null when they're typing. */
  private recalled: number | null = null
  private at = 0
  /** Esc closed the suggestions for this text. */
  private dismissed: string | null = null
  private columns = 80

  constructor(readonly options: ComposerOptions) {}

  get text() {
    return this.editor.text
  }

  /** Messages sent before, for Up. */
  remember(texts: string[]) {
    this.sent = texts
  }

  private suggestions(): Suggestion[] {
    const before = this.editor.before
    if (this.dismissed === before) return []
    const slash = /^\/([\w:.-]*)$/.exec(before)
    if (slash && this.editor.text === before) {
      const query = slash[1]!.toLowerCase()
      const seen = new Set<string>()
      const all = this.options.commands().filter(({ name }) => !seen.has(name) && seen.add(name))
      const starts = all.filter(({ name }) => name.toLowerCase().startsWith(query))
      const has = all.filter(({ name }) => !name.toLowerCase().startsWith(query) && name.toLowerCase().includes(query))
      return [...starts, ...has].map((command) => ({
        label: `/${command.name}`,
        about: command.about,
        take: () => {
          if (command.run) {
            this.editor.set('')
            command.run('')
          } else this.editor.set(`/${command.name} `)
        },
      }))
    }
    const mention = /(?:^|\s)@([^\s@]*)$/.exec(before)
    if (mention && this.options.files) {
      const files = this.options.files()
      if (!files) return []
      const query = mention[1]!.toLowerCase()
      const score = (path: string) => {
        const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
        return name.startsWith(query) ? 0 : name.includes(query) ? 1 : 2
      }
      return files
        .filter((path) => path.toLowerCase().includes(query))
        .sort((a, b) => score(a) - score(b) || a.length - b.length)
        .slice(0, 50)
        .map((path) => ({ label: path, take: () => this.editor.replaceBefore(mention[1]!.length + 1, `@${path} `) }))
    }
    return []
  }

  /** The box, its suggestions over it. `hint`: at the right under it. */
  render(columns: number, maxRows: number, { focused, under }: { focused: boolean; under: string }) {
    this.columns = columns - 4
    const list = focused ? this.suggestions() : []
    this.at = Math.min(this.at, Math.max(0, list.length - 1))
    const top = Math.max(0, Math.min(this.at - SHOWN + 1, list.length - SHOWN))
    const names = Math.min(34, Math.max(0, ...list.slice(top, top + SHOWN).map((item) => width(item.label))) + 2)
    const suggested = list.slice(top, top + SHOWN).map((item, i) => {
      const line = item.about ? `  ${fit(item.label, names)}${dim(oneLine(item.about))}` : `  ${item.label}`
      return i + top === this.at ? selected(fit(line, columns)) : clip(line, columns)
    })
    const layout = this.editor.layout(this.columns)
    const tall = Math.max(1, Math.min(layout.rows.length, maxRows))
    const from = Math.max(0, Math.min(layout.y, layout.rows.length - tall, Math.max(layout.y - tall + 1, 0) || layout.y))
    const first = layout.y < from ? layout.y : layout.y >= from + tall ? layout.y - tall + 1 : from
    const border = focused ? pink : dim
    const rows = layout.rows.slice(first, first + tall)
    const lines = [
      ...suggested,
      border(`╭${'─'.repeat(columns - 2)}╮`),
      ...rows.map((row, i) => {
        const text = this.editor.text
          ? first + i === 0 && /^\/\S/.test(row)
            ? row.replace(/^\/\S+/, (name) => bold(pink(name)))
            : row
          : dim(cut(this.options.placeholder(), 0, this.columns))
        return `${border('│')} ${fit(text, columns - 4)} ${border('│')}`
      }),
      ...(this.attachments.length
        ? [
            `${border('│')} ${fit(dim(this.attachments.map((file) => `⎘ ${oneLine(file.name)}`).join('  ')) + dim('   ctrl+x removes'), columns - 4)} ${border('│')}`,
          ]
        : []),
      border(`╰${'─'.repeat(columns - 2)}╯`),
      under,
    ]
    return {
      lines,
      cursor: focused ? { x: 2 + layout.x, y: suggested.length + 1 + layout.y - first } : undefined,
      suggestions: suggested.length,
      first: top,
    }
  }

  paste(text: string) {
    if (looksLikePicture(text)) return void this.attach(text, () => this.editor.insert(text))
    this.editor.insert(text)
    this.typed()
  }

  /** Adds a file by its path. */
  async attach(path: string, otherwise?: () => void) {
    try {
      this.add(await readAttachment(path))
    } catch (error) {
      if (otherwise) otherwise()
      else this.options.onError((error as Error).message)
    }
    this.options.draw()
  }

  private add(file: Attachment) {
    if (this.attachments.length >= 10) return this.options.onError('Up to 10 files at a time.')
    if (this.attachments.reduce((sum, one) => sum + one.size, file.size) > 10 * 1024 * 1024)
      return this.options.onError('Files can be up to 10 MB together.')
    this.attachments.push(file)
  }

  private typed() {
    this.recalled = null
    this.dismissed = null
    this.at = 0
    this.options.onType?.(this.editor.text)
  }

  /** Picks the suggestion at a row of the box (a click). */
  pressSuggestion(index: number) {
    this.suggestions()[index]?.take()
    this.at = 0
  }

  private send(now: boolean) {
    const text = this.editor.text.trim()
    if (!text) return
    const name = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text)
    const command = name && this.options.commands().find((one) => one.name === name[1] && one.run)
    this.editor.set('')
    this.recalled = null
    if (command) return command.run!(name![2]?.trim() ?? '')
    const files = this.attachments
    this.attachments = []
    this.sent.push(text)
    this.options.onSend(text, files, now)
  }

  /** A key; false when it's not for the box. */
  key(event: Key): boolean {
    const name = chord(event)
    const list = this.suggestions()
    if (list.length) {
      if (name === 'up' || name === 'ctrl+p') this.at = (this.at - 1 + list.length) % list.length
      else if (name === 'down' || name === 'ctrl+n') this.at = (this.at + 1) % list.length
      else if (name === 'esc') this.dismissed = this.editor.before
      else if (name === 'tab' || name === 'enter') {
        const item = list[this.at]!
        // The whole name is typed already: Enter sends it, like any message.
        if (
          name === 'enter' &&
          item.label === this.editor.text &&
          !this.options.commands().find((one) => `/${one.name}` === item.label)?.run
        )
          this.send(false)
        else item.take()
        this.at = 0
      } else return this.edit(event)
      return true
    }
    if (name === 'enter') {
      // "\" then Enter: a new line, in terminals where Shift+Enter is only Enter.
      if (this.editor.before.endsWith('\\')) this.editor.replaceBefore(1, '\n')
      else this.send(false)
      return true
    }
    if (name === 'ctrl+s' || name === 'ctrl+enter') {
      this.send(true)
      return true
    }
    if (name === 'ctrl+x' && this.attachments.length) {
      this.attachments.pop()
      return true
    }
    if (name === 'ctrl+v') {
      void clipboardPicture().then(
        (file) => {
          if (file) this.add(file)
          else this.options.onError('There’s no picture on the clipboard.')
          this.options.draw()
        },
        (error: Error) => this.options.onError(error.message),
      )
      return true
    }
    return this.edit(event)
  }

  private edit(event: Key) {
    const before = this.editor.text
    const used = this.editor.key(event, this.columns)
    if (this.editor.text !== before) this.typed()
    if (used) return true
    // Up past the first row: what was sent before, and Down back to what was typed.
    if (event.name === 'up' && !event.ctrl && !event.alt && this.sent.length && (this.recalled !== null || !this.editor.text)) {
      this.recalled = Math.max(0, (this.recalled ?? this.sent.length) - 1)
      this.editor.set(this.sent[this.recalled]!)
      return true
    }
    if (event.name === 'down' && this.recalled !== null) {
      this.recalled = this.recalled + 1 < this.sent.length ? this.recalled + 1 : null
      this.editor.set(this.recalled === null ? '' : this.sent[this.recalled]!)
      return true
    }
    return false
  }
}

/** Small labels in a row under a box, each of which opens something. */
export class Chips {
  /** The one the keys are on; null when they're in the box. */
  at: number | null = null
  private places: { from: number; to: number }[] = []
  private list: { label: string; open: () => void }[] = []

  render(list: { label: string; open: () => void }[], columns: number, right = '') {
    this.list = list
    this.places = []
    if (this.at !== null) this.at = Math.min(this.at, list.length - 1)
    let out = ''
    let used = 1
    const room = columns - width(right) - 2
    for (const [i, { label }] of list.entries()) {
      const text = clip(oneLine(label), 30)
      const wide = width(text) + 2
      if (used + wide > room) break
      this.places.push({ from: used, to: used + wide })
      out += i === this.at ? selected(` ${text} `) : ` ${dim(text)} `
      used += wide + 1
      if (i < list.length - 1) out += dim('·')
    }
    return between(` ${out}`, right, columns)
  }

  /** A click at this column. */
  press(x: number) {
    const index = this.places.findIndex((place) => x >= place.from && x < place.to)
    if (index >= 0) this.list[index]?.open()
    return index >= 0
  }

  key(event: Key): boolean {
    if (this.at === null) return false
    const name = chord(event)
    if (name === 'left' || name === 'shift+tab') this.at = (this.at - 1 + this.list.length) % this.list.length
    else if (name === 'right' || name === 'tab') this.at = (this.at + 1) % this.list.length
    else if (name === 'enter' || name === 'space' || name === 'down') this.list[this.at]?.open()
    else if (name === 'up' || name === 'esc') this.at = null
    else {
      // Typing goes back to the box.
      this.at = null
      return false
    }
    return true
  }
}
