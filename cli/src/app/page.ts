import { chord, type Key } from '../tui/keys.js'
import { bold, dim, selected } from '../tui/style.js'
import type { Frame } from '../tui/terminal.js'
import { between, clip, fit, oneLine } from '../tui/text.js'
import { header, type View } from './app.js'

export interface Row {
  label: string
  /** At the right. */
  value?: string
  /** Under the label, dim. */
  about?: string
  section?: string
  /** Enter, or a click. */
  run?: () => void
  /** Other keys on this row. */
  keys?: Record<string, () => void>
  id?: string
}

export interface PageOptions {
  title: string
  rows: () => Row[]
  /** Said when there are none. */
  empty?: () => string
  right?: () => string
  hints?: () => [string, string][]
  /** Keys for the whole page. */
  keys?: Record<string, () => void>
  /** As wide as the screen, in place of a column that's easy to read. */
  full?: boolean
}

/** On one line, in the colors it has. */
const flat = (text: string) => text.replace(/\s*[\r\n\t]+\s*/g, ' ')

/** A screen that's a list: settings, files, connections. */
export class Page implements View {
  at = 0
  private top = 0
  private rows: Row[] = []
  private lineRows: number[] = []

  constructor(readonly options: PageOptions) {}

  get title() {
    return this.options.title
  }
  get row() {
    return this.rows[this.at]
  }

  render(columns: number, rows: number, focused: boolean): Frame {
    this.rows = this.options.rows()
    this.at = Math.max(0, Math.min(this.at, this.rows.length - 1))
    const wide = this.options.full ? columns - 2 : Math.min(columns - 4, 88)
    const pad = ' '.repeat(this.options.full ? 1 : Math.max(1, Math.min(4, Math.floor((columns - wide) / 2))))
    const body: { text: string; row: number }[] = []
    let section: string | undefined
    this.rows.forEach((row, index) => {
      if (row.section && row.section !== section) {
        if (body.length) body.push({ text: '', row: -1 })
        body.push({ text: dim(row.section), row: -1 })
      }
      section = row.section ?? section
      const line = between(` ${flat(row.label)}`, row.value ? ` ${dim(clip(flat(row.value), Math.floor(wide * 0.6)))} ` : '', wide)
      body.push({ text: focused && index === this.at ? selected(line) : line, row: index })
      if (row.about) body.push({ text: dim(clip(` ${flat(row.about)}`, wide)), row: index })
    })
    if (!body.length) body.push({ text: dim(` ${this.options.empty?.() ?? 'Nothing here yet.'}`), row: -1 })
    const room = rows - 2
    const from = body.findIndex((line) => line.row === this.at)
    const to = body.findLastIndex((line) => line.row === this.at)
    if (from <= this.top + 1) this.top = Math.max(0, from - 1)
    if (to >= this.top + room) this.top = to - room + 1
    this.top = Math.max(0, Math.min(this.top, body.length - room))
    const visible = body.slice(this.top, this.top + room)
    this.lineRows = [-1, -1, ...visible.map((line) => line.row)]
    return {
      lines: [
        header(bold(oneLine(this.options.title)), this.options.right?.() ?? '', columns),
        '',
        ...visible.map((line) => pad + fit(line.text, wide)),
      ],
    }
  }

  hints(): [string, string][] {
    return (
      this.options.hints?.() ?? [
        ['enter', 'open'],
        ['esc', 'back'],
      ]
    )
  }

  key(event: Key): boolean {
    const name = chord(event)
    const move = (by: number) => {
      this.at = Math.max(0, Math.min(this.rows.length - 1, this.at + by))
      return true
    }
    const own = this.row?.keys?.[name] ?? this.options.keys?.[name]
    if (own) {
      own()
      return true
    }
    switch (name) {
      case 'up':
      case 'k':
        return move(-1)
      case 'down':
      case 'j':
        return move(1)
      case 'pageup':
        return move(-10)
      case 'pagedown':
        return move(10)
      case 'home':
        return move(-Infinity)
      case 'end':
        return move(Infinity)
      case 'enter':
      case 'space':
        this.row?.run?.()
        return true
    }
    return false
  }

  mouse(action: 'press' | 'up' | 'down', _x: number, y: number) {
    if (action !== 'press') {
      this.at = Math.max(0, Math.min(this.rows.length - 1, this.at + (action === 'up' ? -3 : 3)))
      return
    }
    const index = this.lineRows[y] ?? -1
    if (index < 0) return
    this.at = index
    this.rows[index]?.run?.()
  }
}
