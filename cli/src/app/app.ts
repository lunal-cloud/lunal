import { api, listen, messageOf } from '../api/client.js'
import type { TaskSummary, ThreadHit } from '../api/types.js'
import { prefs, savePrefs } from '../config.js'
import { data, onChange } from '../data.js'
import { chord, type InputEvent, type Key } from '../tui/keys.js'
import { hints } from '../tui/code.js'
import { bold, dim, green, pink, red, selected, setBackground, spin, yellow } from '../tui/style.js'
import { Terminal, type Frame } from '../tui/terminal.js'
import { between, clip, fit, oneLine, overlay } from '../tui/text.js'
import {
  Confirm,
  Form,
  Picker,
  Reader,
  type ConfirmOptions,
  type FormOptions,
  type Overlay,
  type PickItem,
  type PickOptions,
} from './overlays.js'
import { copy, openPage } from './system.js'

/** One screen of the app: what fills it beside the threads. */
export interface View {
  /** Draws itself into this much room. */
  render(columns: number, rows: number, focused: boolean): Frame
  /** A key; false when it has no use for it. */
  key(event: Key): boolean
  paste?(text: string): void
  mouse?(action: 'press' | 'up' | 'down', x: number, y: number): void
  /** What the bottom line says it can do. */
  hints(): [key: string, what: string][]
  /** What it adds to the command menu, first. */
  commands?(): PickItem[]
  /** On top again (opened, or come back to). */
  shown?(): void
  closed?(): void
  /** The task it's about, lit in the list. */
  taskId?: string
  /** The window's title. */
  title?: string
}

const SIDEBAR = 32
/** Narrower than this, the threads open over the screen instead of beside it. */
const WITH_SIDEBAR = 96

export const age = (iso: string) => {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (seconds < 60) return 'now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  return seconds < 604_800 ? `${Math.floor(seconds / 86_400)}d` : `${Math.floor(seconds / 604_800)}w`
}

interface SideRow {
  text: string
  run?: () => void
  taskId?: string
}

export class App {
  readonly terminal: Terminal
  private views: View[] = []
  private overlays: Overlay[] = []
  private toast: { text: string; until: number } | null = null
  private drawing: ReturnType<typeof setTimeout> | null = null
  private drawnAt = 0
  private ticker: ReturnType<typeof setInterval> | null = null
  private inSidebar = false
  private sideAt = 0
  private sideTop = 0
  private sideRows: SideRow[] = []
  /** Something turns on screen: draw it again soon. */
  private moving = false
  private overlayAt = { x: 0, y: 0, rows: 0, columns: 0 }
  private quitAt = 0
  private stopAlerts = () => {}
  /** Threads with news since they were last looked at. */
  private news = new Map<string, 'done' | 'input'>()
  private finish: () => void = () => {}
  /** Opens the app's pages; given by main, so the parts don't import each other in circles. */
  pages!: {
    newTask: () => void
    task: (id: string, chatId?: string, messageId?: string) => void
    settings: () => void
    help: () => void
    commands: () => PickItem[]
  }

  constructor() {
    this.terminal = new Terminal(
      (event) => this.input(event),
      () => this.draw(),
    )
    onChange(() => this.draw())
  }

  /** Runs until they quit. */
  run() {
    return new Promise<void>((resolve) => {
      this.finish = resolve
      this.terminal.setMouse(prefs.mouse)
      this.terminal.start()
      this.ticker = setInterval(() => this.tick(), 100)
      this.stopAlerts = listen('/tasks/alerts', (event, text) => {
        if (event === 'alert') this.alert(JSON.parse(text) as { kind: 'done' | 'input'; taskId: string })
      })
      this.draw()
    })
  }

  quit() {
    this.view?.closed?.()
    this.stopAlerts()
    if (this.ticker) clearInterval(this.ticker)
    if (this.drawing) clearTimeout(this.drawing)
    this.terminal.title('')
    this.terminal.stop()
    this.finish()
  }

  // --- Screens ---

  get view() {
    return this.views.at(-1)
  }

  /** Opens a screen over this one; Esc comes back. */
  open(view: View) {
    this.views.push(view)
    this.entered()
  }

  /** Opens a screen in place of everything. */
  start(view: View) {
    for (const old of this.views) old.closed?.()
    this.views = [view]
    this.entered()
  }

  back() {
    if (this.views.length < 2) return false
    this.views.pop()!.closed?.()
    this.entered()
    return true
  }

  private entered() {
    this.inSidebar = false
    const { view } = this
    if (view?.taskId) this.news.delete(view.taskId)
    this.terminal.title(view?.title ? `${oneLine(view.title)} · Lunal` : 'Lunal')
    view?.shown?.()
    this.draw()
  }

  // --- Over a screen ---

  private over(make: (close: () => void) => Overlay) {
    const close = () => {
      this.overlays = this.overlays.filter((one) => one !== mine)
      this.draw()
    }
    const mine = make(close)
    this.overlays.push(mine)
    this.draw()
    return close
  }
  pick = (options: PickOptions) => this.over((close) => new Picker(options, close))
  form = (options: FormOptions) => this.over((close) => new Form(options, close, () => this.draw()))
  confirm = (options: ConfirmOptions) => this.over((close) => new Confirm(options, close, () => this.draw()))
  read = (title: string, body: (columns: number) => string[]) => this.over((close) => new Reader(title, body, close))
  /** One thing to type. */
  ask = (
    title: string,
    options: {
      value?: string
      placeholder?: string
      text?: string
      action?: string
      secret?: boolean
      multiline?: boolean
      required?: boolean
      onSubmit: (value: string) => Promise<unknown> | unknown
    },
  ) =>
    this.form({
      title,
      text: options.text,
      action: options.action ?? 'Save',
      fields: [{ key: 'value', label: title, required: true, ...options }],
      onSubmit: ({ value }) => options.onSubmit(value!),
    })

  say(text: string, kind: 'ok' | 'error' | 'info' = 'info') {
    const mark = kind === 'ok' ? green('✓ ') : kind === 'error' ? red('✗ ') : ''
    this.toast = { text: mark + oneLine(text), until: Date.now() + (kind === 'error' ? 8000 : 4000) }
    this.draw()
  }

  /** Does something, saying how it went if it went wrong (or right, with `done`). */
  async attempt<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
    try {
      const result = await work()
      if (done) this.say(done, 'ok')
      return result
    } catch (error) {
      this.say(messageOf(error), 'error')
      return undefined
    }
  }

  copy(text: string, what: string) {
    copy(this.terminal, text)
    this.say(`${what} copied`, 'ok')
  }

  /** Opens a page in their browser, or shows its address when there's none here. */
  async browse(url: string, what = 'Opened in your browser') {
    if (await openPage(url)) return this.say(what, 'ok')
    copy(this.terminal, url)
    this.read('Open this in your browser', () => [url, '', dim('The address is copied.')])
  }

  // --- News ---

  private alert({ kind, taskId }: { kind: 'done' | 'input'; taskId: string }) {
    if (prefs.sounds) this.terminal.bell(kind === 'done' ? 1 : 2)
    if (this.view?.taskId !== taskId) {
      this.news.set(taskId, kind)
      const title = data.tasks.data?.find((task) => task.id === taskId)?.title
      if (title) this.say(`${kind === 'done' ? 'Done' : 'Needs you'}: ${title}`)
    }
    void data.tasks.again()
  }

  private tick() {
    const running = data.tasks.data?.some((task) => task.status === 'RUNNING' || task.naming)
    if (running) data.tasks.keepWithin(data.tasks.data!.some((task) => task.naming) ? 5000 : 15_000)
    if (this.toast && Date.now() > this.toast.until) {
      this.toast = null
      this.draw()
    } else if (this.moving || Date.now() - this.drawnAt > 15_000) this.draw()
  }

  // --- Drawing ---

  /** Draws soon: once for whatever changes together, and at most about 40 times a second. */
  draw() {
    if (this.drawing) return
    this.drawing = setTimeout(
      () => {
        this.drawing = null
        this.drawnAt = Date.now()
        this.terminal.draw(this.frame())
      },
      Math.max(0, 25 - (Date.now() - this.drawnAt)),
    )
  }

  private get sidebarShown() {
    return prefs.sidebar && this.terminal.columns >= WITH_SIDEBAR
  }

  private frame(): Frame {
    const { columns, rows } = this.terminal
    if (columns < 40 || rows < 12) return { lines: [clip('Make this window a little bigger.', columns)] }
    const side = this.sidebarShown
    const left = side ? SIDEBAR + 1 : 0
    const room = columns - left
    const body = this.view?.render(room, rows - 1, !this.inSidebar && !this.overlays.length) ?? { lines: [] }
    const sidebar = side ? this.sidebar(rows) : []
    const foot = this.toast
      ? ` ${this.toast.text}`
      : ` ${hints(
          this.inSidebar
            ? [
                ['enter', 'open'],
                ['p', 'pin'],
                ['r', 'rename'],
                ['a', 'archive'],
                ['d', 'delete'],
                ['esc', 'back'],
              ]
            : [...(this.view?.hints() ?? []), ['ctrl+k', 'menu']],
          room - 2,
        )}`
    let lines = Array.from({ length: rows }, (_, row) => {
      const main = row === rows - 1 ? clip(foot, room) : clip(body.lines[row] ?? '', room)
      return side ? `${sidebar[row] ?? ' '.repeat(SIDEBAR)}${dim('│')}${main}` : main
    })
    let cursor = body.cursor && !this.inSidebar ? { x: body.cursor.x + left, y: body.cursor.y } : undefined
    const top = this.overlays.at(-1)
    if (top) {
      const wide = Math.min(top.wide, columns - 4)
      const box = top.render(wide - 4, rows - 6)
      const x = Math.floor((columns - wide) / 2)
      const y = Math.max(1, Math.floor((rows - box.lines.length - 2) / 3))
      this.overlayAt = { x, y, rows: box.lines.length + 2, columns: wide }
      const framed = [
        dim(`╭${'─'.repeat(wide - 2)}╮`),
        ...box.lines.map((line) => `${dim('│')} ${fit(line, wide - 4)} ${dim('│')}`),
        dim(`╰${'─'.repeat(wide - 2)}╯`),
      ]
      lines = lines.map((line, row) => (framed[row - y] ? overlay(line, framed[row - y]!, x, columns) : line))
      cursor = box.cursor && { x: box.cursor.x + x + 2, y: box.cursor.y + y + 1 }
    }
    this.moving = lines.some((line) => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(line))
    return { lines, cursor }
  }

  /** What to say about a thread with one mark. */
  mark(task: TaskSummary) {
    const news = this.news.get(task.id)
    if (news === 'input') return yellow('?')
    if (task.status === 'RUNNING') return spin()
    if (task.status === 'FAILED') return red('●')
    return news === 'done' ? green('●') : dim('○')
  }

  private sidebar(rows: number): string[] {
    const tasks = data.tasks.get()
    const me = data.me.get()
    const list: SideRow[] = [{ text: `${pink('+')} New task`, run: () => this.pages.newTask() }]
    const add = (title: string, some: TaskSummary[]) => {
      if (!some.length) return
      list.push({ text: '' }, { text: dim(title) })
      for (const task of some) {
        const title = between(`${this.mark(task)} ${oneLine(task.title)}`, ` ${dim(age(task.updatedAt))}`, SIDEBAR - 2)
        list.push({ text: task.id === this.view?.taskId ? bold(title) : title, taskId: task.id, run: () => this.pages.task(task.id) })
      }
    }
    add('Pinned', tasks?.filter((task) => task.pinned) ?? [])
    add('Threads', tasks?.filter((task) => !task.pinned) ?? [])
    if (!tasks) list.push({ text: '' }, { text: data.tasks.error ? red('Couldn’t load threads') : `${spin()} ${dim('Loading threads')}` })
    else if (!tasks.length) list.push({ text: '' }, { text: dim('No threads yet') })
    const settings: SideRow = { text: `${dim('⚙')} Settings`, run: () => this.pages.settings() }
    this.sideRows = [...list, settings]
    while (this.sideRows[this.sideAt] && !this.sideRows[this.sideAt]!.run) this.sideAt++
    this.sideAt = Math.min(this.sideAt, this.sideRows.length - 1)

    const room = rows - 5
    if (this.sideAt < list.length) {
      if (this.sideAt < this.sideTop + 2) this.sideTop = Math.max(0, this.sideAt - 2)
      if (this.sideAt >= this.sideTop + room) this.sideTop = this.sideAt - room + 1
    }
    this.sideTop = Math.max(0, Math.min(this.sideTop, list.length - room))
    const line = ({ text, taskId }: SideRow, index: number) => {
      const shown = ` ${fit(text, SIDEBAR - 2)} `
      return (this.inSidebar && index === this.sideAt) || (taskId && taskId === this.view?.taskId) ? selected(shown) : shown
    }
    const visible = list.slice(this.sideTop, this.sideTop + room).map((row, i) => line(row, i + this.sideTop))
    while (visible.length < room) visible.push(' '.repeat(SIDEBAR))
    const name = me ? [me.firstName, me.lastName].filter(Boolean).join(' ') || me.email : ''
    return [
      fit(` ${bold(pink('Lunal'))}`, SIDEBAR),
      ' '.repeat(SIDEBAR),
      ...visible,
      ' '.repeat(SIDEBAR),
      line(settings, list.length),
      fit(` ${dim(oneLine(name))}`, SIDEBAR),
    ]
  }

  // --- Input ---

  private input(event: InputEvent) {
    if (event.type === 'background') {
      if (setBackground(event.answer)) this.draw()
      return
    }
    try {
      this.handle(event)
    } catch (error) {
      this.say(messageOf(error), 'error')
    }
    this.draw()
  }

  private handle(event: InputEvent) {
    const top = this.overlays.at(-1)
    if (top) {
      if (event.type === 'mouse' && event.action === 'press') {
        const { x, y, rows, columns } = this.overlayAt
        const inside = event.x >= x && event.x < x + columns && event.y >= y && event.y < y + rows
        if (inside) top.press?.(event.y - y - 1)
        else top.input({ type: 'key', name: 'esc', ctrl: false, alt: false, shift: false })
        return
      }
      return top.input(event)
    }
    if (event.type === 'mouse') return this.mouse(event)
    if (event.type === 'paste') {
      this.inSidebar = false
      return this.view?.paste?.(event.text)
    }
    if (event.type !== 'key') return
    const name = chord(event)
    if (name === 'ctrl+c') {
      // What's typed goes first; then twice to leave.
      if (!this.inSidebar && this.view?.key(event)) return
      if (Date.now() - this.quitAt < 2000) return this.quit()
      this.quitAt = Date.now()
      return this.say('Press ctrl+c again to quit')
    }
    if (this.global(name)) return
    if (this.inSidebar) return this.sidebarKey(name)
    if (this.view?.key(event)) return
    if (name === 'esc') return void this.back()
    if (name === 'tab') this.focusThreads()
  }

  private global(name: string) {
    switch (name) {
      case 'ctrl+k':
        this.pick({
          title: 'Do something',
          placeholder: 'Find a command or a thread',
          items: () => [...(this.view?.commands?.() ?? []), ...this.pages.commands()],
        })
        return true
      case 'ctrl+n':
        this.pages.newTask()
        return true
      case 'ctrl+p':
        this.pickThread()
        return true
      case 'ctrl+b':
        savePrefs({ sidebar: !prefs.sidebar })
        this.inSidebar = false
        return true
      case 'f1':
        this.pages.help()
        return true
    }
    return false
  }

  focusThreads() {
    if (!this.sidebarShown) return this.pickThread()
    this.inSidebar = true
    const at = this.sideRows.findIndex((row) => row.taskId && row.taskId === this.view?.taskId)
    this.sideAt = at >= 0 ? at : 0
  }

  /** Every thread, found by its name or by what was said in it. */
  pickThread() {
    let hits: ThreadHit[] = []
    let query = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    this.pick({
      title: 'Threads',
      placeholder: 'Find a thread, or something said in one',
      onType: (typed) => {
        query = typed
        clearTimeout(timer)
        if (typed.length < 3) return void (hits = [])
        timer = setTimeout(async () => {
          const found = await api.get<ThreadHit[]>('/tasks/search', { q: typed, limit: 20 }).catch(() => [])
          if (query !== typed) return
          hits = found.filter((hit) => hit.match)
          this.draw()
        }, 250)
      },
      items: () => [
        ...(data.tasks.get() ?? []).map((task) => ({
          section: 'Threads',
          label: task.title,
          hint: `${task.repoFullName.split('/').pop() ?? ''} ${age(task.updatedAt)}`,
          words: task.repoFullName,
          current: task.id === this.view?.taskId,
          run: () => this.pages.task(task.id),
        })),
        ...hits.map(({ task, match }) => ({
          section: 'Said in them',
          label: match!.snippet,
          hint: task.title,
          words: query,
          run: () => this.pages.task(task.id, match!.chatId, match!.messageId),
        })),
      ],
    })
  }

  private sidebarKey(name: string) {
    const move = (by: number) => {
      let at = this.sideAt
      do at += by
      while (this.sideRows[at] && !this.sideRows[at]!.run)
      if (this.sideRows[at]) this.sideAt = at
    }
    const row = this.sideRows[this.sideAt]
    if (name === 'up' || name === 'k') move(-1)
    else if (name === 'down' || name === 'j') move(1)
    else if (name === 'enter' || name === 'right' || name === 'l') {
      this.inSidebar = false
      row?.run?.()
    } else if (name === 'esc' || name === 'tab' || name === 'left') this.inSidebar = false
    else if (row?.taskId) this.taskKey?.(name, row.taskId)
  }
  /** p, r, a and d on a thread in the list. */
  taskKey?: (name: string, taskId: string) => void

  private mouse(event: Extract<InputEvent, { type: 'mouse' }>) {
    const left = this.sidebarShown ? SIDEBAR + 1 : 0
    if (event.x >= left) {
      if (event.action === 'press') this.inSidebar = false
      return this.view?.mouse?.(event.action, event.x - left, event.y)
    }
    if (event.action !== 'press') {
      this.sideTop += event.action === 'up' ? -3 : 3
      // Scrolled by hand: the keys start again from what's in sight.
      if (!this.inSidebar) this.sideAt = Math.max(this.sideTop + 2, 0)
      return
    }
    const settings = this.terminal.rows - 2
    const row = event.y === settings ? this.sideRows.at(-1) : this.sideRows.slice(0, -1)[event.y - 2 + this.sideTop]
    row?.run?.()
  }
}

/** A screen's first line: where they are, and what state it's in. */
export const header = (title: string, right: string, columns: number) => between(` ${title}`, right ? `${right} ` : '', columns)
