import type { InputEvent, Key } from '../tui/keys.js'
import { chord } from '../tui/keys.js'
import { Editor } from '../tui/editor.js'
import { bold, dim, inverse, pink, red, selected, spin, wash } from '../tui/style.js'
import { between, clean, clip, cut, fit, oneLine, width, wrap } from '../tui/text.js'
import { messageOf } from '../api/client.js'

/* What opens over a screen: a list to pick from, something to type, a yes or no. */

export interface Overlay {
  /** The box's lines without its border, and the cursor in them. */
  render(columns: number, rows: number): { lines: string[]; cursor?: { x: number; y: number } }
  /** How wide it wants to be. */
  wide: number
  input(event: InputEvent): void
  /** A click on one of its lines. */
  press?(row: number): void
}

export interface PickItem {
  label: string
  /** At the right, dim. */
  hint?: string
  /** A heading over the first item that has it. */
  section?: string
  /** Found by these words too. */
  words?: string
  current?: boolean
  /** Shown, but can't be picked. */
  off?: boolean
  run: () => void
}

export interface PickOptions {
  title: string
  items: () => PickItem[]
  placeholder?: string
  empty?: string
  /** Finds by itself (a server's search): called as they type. */
  onQuery?: (query: string) => void
  /** Hears what's typed: more may be found for it elsewhere. */
  onType?: (query: string) => void
  /** Offered last, from what was typed. */
  typed?: (query: string) => PickItem | null
}

const matches = (item: PickItem, words: string[]) => {
  const text = `${item.label} ${item.words ?? ''} ${item.section ?? ''}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

export class Picker implements Overlay {
  wide = 76
  private search = new Editor()
  private at = 0
  private top = 0
  /** Each line's item, for clicks. */
  private rowItems: (number | null)[] = []
  private shown: PickItem[] = []

  constructor(
    private readonly options: PickOptions,
    private readonly close: () => void,
  ) {
    this.shown = this.list()
    this.at = Math.max(
      0,
      this.shown.findIndex((item) => item.current),
    )
  }

  private list() {
    const query = this.search.text.trim()
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const items = this.options.items()
    const found = this.options.onQuery || !words.length ? items : items.filter((item) => matches(item, words))
    // What starts with the word comes before what only has it, when it's one list.
    if (words.length && !this.options.onQuery && !items.some((item) => item.section)) {
      const rank = (item: PickItem) => (item.label.toLowerCase().startsWith(words[0]!) ? 0 : 1)
      found.sort((a, b) => rank(a) - rank(b))
    }
    const typed = query && this.options.typed?.(query)
    return typed ? [...found, typed] : found
  }

  render(columns: number, rows: number) {
    this.shown = this.list()
    this.at = Math.min(this.at, Math.max(0, this.shown.length - 1))
    const body: { text: string; item: number | null }[] = []
    let section: string | undefined
    this.shown.forEach((item, index) => {
      if (item.section && item.section !== section) {
        if (body.length) body.push({ text: '', item: null })
        body.push({ text: dim(item.section), item: null })
      }
      section = item.section ?? section
      const mark = item.current ? pink('✓ ') : '  '
      const label = item.off ? dim(oneLine(item.label)) : oneLine(item.label)
      const line = between(`${mark}${label}`, item.hint ? ` ${dim(clip(oneLine(item.hint), Math.floor(columns * 0.55)))} ` : '', columns)
      body.push({ text: index === this.at ? selected(line) : line, item: index })
    })
    if (!body.length) body.push({ text: dim(`  ${this.options.empty ?? 'Nothing found.'}`), item: null })
    const room = Math.max(3, rows - 3)
    const line = Math.max(
      0,
      body.findIndex((entry) => entry.item === this.at),
    )
    // The heading over the first item shows with it.
    if (line <= this.top + 1) this.top = Math.max(0, line - 1)
    if (line >= this.top + room) this.top = line - room + 1
    this.top = Math.max(0, Math.min(this.top, body.length - room))
    const visible = body.slice(this.top, this.top + room)
    this.rowItems = [null, null, null, ...visible.map((entry) => entry.item)]
    const { text } = this.search
    const shownQuery = text || dim(this.options.placeholder ?? 'Type to find')
    return {
      lines: [
        bold(this.options.title),
        `${pink('❯')} ${clip(shownQuery, columns - 2)}`,
        dim('─'.repeat(columns)),
        ...visible.map((entry) => entry.text),
      ],
      cursor: { x: Math.min(columns - 1, 2 + width(this.search.before)), y: 1 },
    }
  }

  private pick(index: number) {
    // Keys can come faster than it's drawn: what's picked is from the list as it is now.
    this.shown = this.list()
    const item = this.shown[index]
    if (!item || item.off) return
    this.close()
    item.run()
  }

  input(event: InputEvent) {
    if (event.type === 'mouse') {
      if (event.action !== 'press') this.move(event.action === 'up' ? -1 : 1)
      return
    }
    if (event.type === 'paste') {
      this.search.insert(event.text)
      return this.changed()
    }
    if (event.type !== 'key') return
    switch (chord(event)) {
      case 'esc':
      case 'ctrl+c':
        return this.close()
      case 'up':
      case 'ctrl+p':
      case 'shift+tab':
        return this.move(-1)
      case 'down':
      case 'ctrl+n':
      case 'tab':
        return this.move(1)
      case 'pageup':
        return this.move(-10, false)
      case 'pagedown':
        return this.move(10, false)
      case 'enter':
        return this.pick(this.at)
    }
    const before = this.search.text
    if (this.search.key(event) && this.search.text !== before) this.changed()
  }

  private changed() {
    this.at = 0
    this.top = 0
    this.shown = this.list()
    this.options.onQuery?.(this.search.text.trim())
    this.options.onType?.(this.search.text.trim())
  }

  private move(by: number, around = true) {
    const count = this.shown.length
    if (!count) return
    this.at = around && Math.abs(by) === 1 ? (this.at + by + count) % count : Math.max(0, Math.min(count - 1, this.at + by))
  }

  press(row: number) {
    const item = this.rowItems[row]
    if (item != null) this.pick(item)
  }
}

export interface FormField {
  key: string
  label: string
  value?: string
  secret?: boolean
  required?: boolean
  placeholder?: string
  help?: string
  multiline?: boolean
  options?: { value: string; label: string }[]
  showWhen?: { field: string; values: string[] }
}

export interface FormOptions {
  title: string
  /** Under the title. */
  text?: string
  fields: FormField[]
  action: string
  /** Throwing shows why and keeps it open. */
  onSubmit: (values: Record<string, string>) => Promise<unknown> | unknown
  onCancel?: () => void
}

/** One or several things to fill in. Enter goes on to the next, and sends after the last. */
export class Form implements Overlay {
  wide = 72
  private editors = new Map<string, Editor>()
  private picked = new Map<string, string>()
  private at = 0
  private busy = false
  private error: string | null = null

  constructor(
    private readonly options: FormOptions,
    private readonly close: () => void,
    private readonly draw: () => void,
  ) {
    for (const field of options.fields) {
      if (field.options) this.picked.set(field.key, field.value ?? field.options[0]?.value ?? '')
      else this.editors.set(field.key, new Editor(field.value ?? '', { multiline: field.multiline }))
    }
  }

  private value(field: FormField) {
    return this.picked.get(field.key) ?? this.editors.get(field.key)!.text
  }

  private fields() {
    return this.options.fields.filter((field) => {
      const { showWhen } = field
      const other = showWhen && this.options.fields.find((candidate) => candidate.key === showWhen.field)
      return !other || showWhen.values.includes(this.value(other))
    })
  }

  render(columns: number, rows: number) {
    const lines = [bold(this.options.title)]
    if (this.options.text) lines.push(...wrap(clean(this.options.text), columns).map(dim))
    let cursor: { x: number; y: number } | undefined
    const fields = this.fields()
    fields.forEach((field, index) => {
      const here = index === this.at
      // A single field is named by the title.
      if (fields.length > 1 || field.label !== this.options.title) lines.push('', here ? bold(field.label) : dim(field.label))
      else lines.push('')
      if (field.options) {
        const value = this.value(field)
        for (const option of field.options) {
          const line = fit(`${option.value === value ? pink('●') : dim('○')} ${option.label}`, columns)
          lines.push(here && option.value === value ? selected(line) : line)
        }
      } else {
        const editor = this.editors.get(field.key)!
        const room = columns - 3
        if (field.secret && !field.multiline) {
          const stars = '•'.repeat(Math.min(room - 1, editor.text.length))
          lines.push(wash(fit(` ${stars || dim(field.placeholder ?? '')}`, columns)))
          if (here) cursor = { x: 1 + Math.min(stars.length, editor.before.length), y: lines.length - 1 }
        } else {
          const layout = editor.layout(room)
          const tall = field.multiline ? Math.max(3, Math.min(8, rows - 12)) : 1
          const top = Math.max(0, layout.y - tall + 1)
          const visible = field.multiline ? layout.rows.slice(top, top + tall) : [layout.rows[layout.y] ?? '']
          while (visible.length < tall) visible.push('')
          if (here) cursor = { x: 1 + layout.x, y: lines.length + (field.multiline ? layout.y - top : 0) }
          const shown = editor.text ? visible : [dim(field.placeholder ?? ''), ...visible.slice(1)]
          lines.push(...shown.map((line) => wash(fit(` ${line}`, columns))))
        }
      }
      if (here && field.help) lines.push(...wrap(clean(field.help), columns).map(dim))
    })
    if (this.error) lines.push('', ...wrap(red(clean(this.error)), columns))
    const multiline = fields[this.at]?.multiline
    lines.push(
      '',
      this.busy
        ? `${spin()} ${dim('One moment…')}`
        : dim(
            `${multiline ? 'ctrl+s' : 'enter'} ${this.at < fields.length - 1 && !multiline ? 'next' : this.options.action.toLowerCase()}   esc cancel`,
          ),
    )
    return { lines, cursor: this.busy ? undefined : cursor }
  }

  private async submit() {
    const fields = this.fields()
    const missing = fields.findIndex((field) => field.required && !this.value(field).trim())
    if (missing >= 0) {
      this.at = missing
      this.error = `${fields[missing]!.label} is needed.`
      return
    }
    this.busy = true
    this.error = null
    try {
      await this.options.onSubmit(Object.fromEntries(fields.map((field) => [field.key, this.value(field).trim()])))
      this.close()
    } catch (error) {
      this.error = messageOf(error)
    }
    this.busy = false
    this.draw()
  }

  input(event: InputEvent) {
    if (this.busy) return
    const fields = this.fields()
    const field = fields[this.at]
    if (!field) return
    const editor = this.editors.get(field.key)
    if (event.type === 'paste') {
      editor?.insert(field.multiline ? event.text : event.text.trim())
      return
    }
    if (event.type !== 'key') return
    this.error = null
    switch (chord(event)) {
      case 'esc':
      case 'ctrl+c':
        this.close()
        return this.options.onCancel?.()
      case 'ctrl+s':
        return void this.submit()
      case 'enter':
        if (this.at < fields.length - 1 && !(field.required && !this.value(field).trim())) return void this.at++
        if (!field.multiline || this.at < fields.length - 1) return void this.submit()
        return void this.submit()
      case 'tab':
        return void (this.at = (this.at + 1) % fields.length)
      case 'shift+tab':
        return void (this.at = (this.at - 1 + fields.length) % fields.length)
    }
    if (field.options && (event.name === 'up' || event.name === 'down')) {
      const index = field.options.findIndex((option) => option.value === this.value(field))
      const next = field.options[(index + (event.name === 'up' ? -1 : 1) + field.options.length) % field.options.length]
      if (next) this.picked.set(field.key, next.value)
      return
    }
    if (!editor?.key(event, this.wide - 4) && (event.name === 'up' || event.name === 'down')) {
      this.at = Math.max(0, Math.min(fields.length - 1, this.at + (event.name === 'up' ? -1 : 1)))
    }
  }
}

export interface ConfirmOptions {
  title: string
  text?: string
  action: string
  danger?: boolean
  onConfirm: () => Promise<unknown> | unknown
}

/** A yes or no. The safe answer is the one Enter gives when it can't be undone. */
export class Confirm implements Overlay {
  wide = 60
  private yes: boolean
  private busy = false
  private error: string | null = null

  constructor(
    private readonly options: ConfirmOptions,
    private readonly close: () => void,
    private readonly draw: () => void,
  ) {
    this.yes = !options.danger
  }

  render(columns: number) {
    const button = (label: string, on: boolean, danger = false) =>
      on ? (danger ? inverse(red(` ${label} `)) : inverse(` ${label} `)) : dim(` ${label} `)
    return {
      lines: [
        bold(this.options.title),
        ...(this.options.text ? wrap(clean(this.options.text), columns).map(dim) : []),
        ...(this.error ? ['', ...wrap(red(clean(this.error)), columns)] : []),
        '',
        this.busy
          ? `${spin()} ${dim('One moment…')}`
          : `${button('Cancel', !this.yes)} ${button(this.options.action, this.yes, this.options.danger)}   ${dim('y / n')}`,
      ],
    }
  }

  private async go() {
    this.busy = true
    try {
      await this.options.onConfirm()
      this.close()
    } catch (error) {
      this.error = messageOf(error)
    }
    this.busy = false
    this.draw()
  }

  input(event: InputEvent) {
    if (this.busy || event.type !== 'key') return
    const name = chord(event as Key)
    if (name === 'y') return void this.go()
    if (name === 'n' || name === 'esc' || name === 'ctrl+c') return this.close()
    if (name === 'enter') return this.yes ? void this.go() : this.close()
    if (['left', 'right', 'tab', 'shift+tab', 'up', 'down'].includes(name)) this.yes = !this.yes
  }
}

/** Something to read: help, a log, a key. */
export class Reader implements Overlay {
  wide = 84
  private top = 0
  private count = 0
  private room = 0

  constructor(
    private readonly title: string,
    private readonly body: (columns: number) => string[],
    private readonly close: () => void,
  ) {}

  render(columns: number, rows: number) {
    const all = this.body(columns)
    this.count = all.length
    this.room = Math.max(1, rows - 4)
    this.top = Math.max(0, Math.min(this.top, all.length - this.room))
    const more = all.length > this.room
    return {
      lines: [
        bold(this.title),
        '',
        ...all.slice(this.top, this.top + this.room).map((line) => cut(line, 0, columns)),
        '',
        dim(more ? '↑↓ scroll   esc close' : 'esc close'),
      ],
    }
  }

  input(event: InputEvent) {
    const scroll = (by: number) => void (this.top = Math.max(0, Math.min(this.count - this.room, this.top + by)))
    if (event.type === 'mouse') return scroll(event.action === 'up' ? -3 : event.action === 'down' ? 3 : 0)
    if (event.type !== 'key') return
    if (event.name === 'up' || event.name === 'k') return scroll(-1)
    if (event.name === 'down' || event.name === 'j') return scroll(1)
    if (event.name === 'pageup') return scroll(-this.room)
    if (event.name === 'pagedown' || event.name === 'space') return scroll(this.room)
    this.close()
  }
}
