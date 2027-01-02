import { api, ApiError, messageOf } from '../api/client.js'
import type { Task } from '../api/types.js'
import { prefs, savePrefs } from '../config.js'
import { data, newId } from '../data.js'
import type { Key } from '../tui/keys.js'
import { chord } from '../tui/keys.js'
import { bold, dim, yellow } from '../tui/style.js'
import type { Frame } from '../tui/terminal.js'
import { width } from '../tui/text.js'
import type { App, View } from './app.js'
import { Chips, Composer, type SlashCommand } from './composer.js'
import { nextAccess, pickAccess, pickAgent, pickBranch, pickEffort, pickEnvironment, pickMachine, pickModel, pickSandbox } from './menus.js'
import { accessLabel, commandsOf, effortLabel, keyLabel, newTaskPicks, picked, placeOf } from './picks.js'
import type { PickItem } from './overlays.js'
import { planNeeded } from './settings.js'
import type { Attachment } from './system.js'

/** While they type, core is asked to get the sandbox ready: this long after a key, and again this often. */
const PREPARE_AFTER_MS = 400
const PREPARE_EVERY_MS = 60_000

export class HomeView implements View {
  title = 'New task'
  private composer: Composer
  private chips = new Chips()
  private timer: ReturnType<typeof setTimeout> | null = null
  private asked = { key: '', at: 0 }
  /** Where things were drawn, for clicks. */
  private rows = { top: 0, suggestions: 0, first: 0, chips: 0 }

  constructor(private readonly app: App) {
    this.composer = new Composer({
      placeholder: () => 'What should the agent do?',
      commands: () => this.slash(),
      onSend: (text, files) => void this.send(text, files),
      onType: () => this.typed(),
      onError: (message) => app.say(message, 'error'),
      draw: () => app.draw(),
    })
    this.composer.editor.set(prefs.draft)
  }

  private typed() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      savePrefs({ draft: this.composer.text })
      this.prepare()
    }, PREPARE_AFTER_MS)
  }

  /** Only makes it quicker: the task starts just the same without. */
  private prepare() {
    const picks = newTaskPicks()
    // A Mac is billed by the day: not ahead.
    if (
      !this.composer.text.trim() ||
      this.missing().length ||
      picks.os !== 'linux' ||
      !data.settings.data?.prepareAhead ||
      !data.me.data?.onboardedAt
    )
      return
    const body = placeOf(picks)
    const key = JSON.stringify(body)
    if (this.asked.key === key && Date.now() - this.asked.at < PREPARE_EVERY_MS) return
    this.asked = { key, at: Date.now() }
    void api.post('/tasks/prepare', body).catch(() => {})
  }

  private pickers(): { name: string; about: string; run: () => void }[] {
    const picks = newTaskPicks()
    return [
      { name: 'environment', about: 'Where it runs: repos, scripts, variables', run: () => pickEnvironment(this.app) },
      ...(picks.environment?.repos[0]
        ? [
            {
              name: 'branch',
              about: 'The branch it starts from',
              run: () => pickBranch(this.app, picks.environment!.repos[0]!.fullName, picks.branch, (branch) => (picked.branch = branch)),
            },
          ]
        : []),
      {
        name: 'agent',
        about: 'Which agent does it',
        run: () =>
          pickAgent(this.app, picks.agentKey?.id, (id) => {
            Object.assign(picked, { agent: id, model: undefined, effort: undefined })
          }),
      },
      {
        name: 'model',
        about: 'The agent’s model',
        run: () =>
          pickModel(this.app, picks.agent?.models ?? [], picks.model?.id, (id) => (picked.model = id), picks.agentKey?.modelsDiscovering),
      },
      {
        name: 'effort',
        about: 'How hard it thinks',
        run: () => pickEffort(this.app, picks.efforts, picks.effort, (effort) => (picked.effort = effort)),
      },
      { name: 'access', about: 'What it may do without asking', run: () => pickAccess(this.app) },
      {
        name: 'sandbox',
        about: 'Whose machine it runs on',
        run: () =>
          pickSandbox(this.app, picks.sandboxKey?.id, (id) => {
            Object.assign(picked, { sandbox: id, size: undefined, os: 'linux' })
          }),
      },
      { name: 'machine', about: 'Its size and system', run: () => pickMachine(this.app) },
    ]
  }

  private slash(): SlashCommand[] {
    const ours = [...this.pickers(), { name: 'attach', about: 'Add a file: /attach path', run: (path?: string) => this.attach(path) }]
    return [
      ...ours,
      ...appCommands(this.app),
      ...commandsOf(newTaskPicks().agentKey?.id).map(({ name, description }) => ({ name, about: description })),
    ]
  }

  private attach(path?: string) {
    if (path) return void this.composer.attach(path)
    this.app.ask('Attach a file', {
      placeholder: '~/Desktop/screenshot.png',
      text: 'Or drop a picture here, or press ctrl+v with one copied.',
      action: 'Attach',
      onSubmit: (typed) => this.composer.attach(typed),
    })
  }

  commands(): PickItem[] {
    return this.pickers().map(({ name, about, run }) => ({
      label: name.charAt(0).toUpperCase() + name.slice(1),
      hint: about,
      section: 'New task',
      run,
    }))
  }

  /** What a first task still needs. */
  private missing(): { text: string; fix: () => void }[] {
    const picks = newTaskPicks()
    const github = data.github.get()
    const out: { text: string; fix: () => void }[] = []
    if (data.credentials.data && !picks.agentKey)
      out.push({ text: 'Connect a coding agent', fix: () => pickAgent(this.app, undefined, (id) => (picked.agent = id)) })
    if (data.credentials.data && !picks.sandboxKey)
      out.push({ text: 'Connect a sandbox provider', fix: () => pickSandbox(this.app, undefined, (id) => (picked.sandbox = id)) })
    const repos = picks.environment?.repos.length
    if (repos && github?.configured && (!github.connected || github.needsReconnect))
      out.push({
        text: 'Connect GitHub',
        fix: () => void this.app.browse(github.connectUrl, 'Connect GitHub in your browser, then come back'),
      })
    if (data.environments.data && !picks.environment) out.push({ text: 'Make an environment', fix: () => pickEnvironment(this.app) })
    return out
  }

  render(columns: number, rows: number, focused: boolean): Frame {
    const picks = newTaskPicks()
    const wide = Math.min(columns - 4, 92)
    const x = Math.floor((columns - wide) / 2)
    const pad = ' '.repeat(x)
    const loading = !data.credentials.data || !data.environments.data
    const chips = this.chips.render(
      this.pickers().map(({ name, run }) => ({
        open: run,
        label:
          {
            environment: picks.environment?.name ?? 'Environment',
            branch: `⎇ ${picks.branch || '…'}`,
            agent: picks.agentKey ? keyLabel(picks.agentKey) : 'Agent',
            model: picks.model?.label ?? 'Model',
            effort: picks.effort ? effortLabel(picks.effort) : 'Effort',
            access: accessLabel(),
            sandbox: picks.sandboxKey ? keyLabel(picks.sandboxKey) : 'Sandbox',
            machine: picks.machine || 'Machine',
          }[name] ?? name,
      })),
      wide,
    )
    const box = this.composer.render(wide, Math.max(3, Math.floor(rows / 3)), {
      focused: focused && this.chips.at === null,
      under: loading ? dim('  Loading…') : chips,
    })
    const name = data.me.get()?.firstName
    const heading = bold(name ? `What’s next, ${name}?` : 'What’s next?')
    const missing = loading ? [] : this.missing()
    const notes = missing.length ? ['', ...missing.map(({ text }, i) => `${yellow('!')} ${text} ${dim(i ? '' : '(press enter)')}`)] : []
    const above = Math.max(2, Math.floor((rows - box.lines.length) / 2) - 2)
    // The box stays where it is as suggestions open over it.
    const start = Math.max(0, above + 2 - box.suggestions)
    const lines: string[] = Array.from({ length: start }, () => '')
    if (start > above) lines[above] = `${' '.repeat(Math.max(0, Math.floor((columns - width(heading)) / 2)))}${heading}`
    lines.push(...[...box.lines, ...notes].map((line) => pad + line))
    this.rows = { top: start, suggestions: box.suggestions, first: box.first, chips: start + box.lines.length - 1 }
    return { lines, cursor: box.cursor && { x: box.cursor.x + x, y: box.cursor.y + start } }
  }

  hints(): [string, string][] {
    return [
      ['enter', 'start'],
      ['shift+enter', 'new line'],
      ['↓', 'options'],
      ['/', 'commands'],
      ['tab', 'threads'],
    ]
  }

  key(event: Key) {
    if (this.chips.key(event)) return true
    const name = chord(event)
    if (name === 'ctrl+c') {
      if (!this.composer.text) return false
      this.composer.editor.set('')
      this.typed()
      return true
    }
    if (name === 'enter' && !this.composer.text.trim()) {
      const missing = data.credentials.data && this.missing()[0]
      if (missing) missing.fix()
      return true
    }
    if (name === 'shift+tab') {
      nextAccess(this.app)
      return true
    }
    if (this.composer.key(event)) return true
    if (name === 'down') {
      this.chips.at = 0
      return true
    }
    return false
  }

  paste(text: string) {
    this.composer.paste(text)
  }

  mouse(action: 'press' | 'up' | 'down', x: number, y: number) {
    if (action !== 'press') return
    const columns = this.app.terminal.columns
    const at = y - this.rows.top
    if (y === this.rows.chips) {
      const room = columns - (prefs.sidebar && columns >= 96 ? 33 : 0)
      this.chips.press(x - Math.floor((room - Math.min(room - 4, 92)) / 2))
    } else if (at >= 0 && at < this.rows.suggestions) this.composer.pressSuggestion(at + this.rows.first)
  }

  closed() {
    if (this.timer) clearTimeout(this.timer)
    savePrefs({ draft: this.composer.text })
  }

  private async send(text: string, files: Attachment[]) {
    const back = () => {
      this.composer.editor.set(text)
      this.composer.attachments = files
      this.app.draw()
    }
    const picks = newTaskPicks()
    const missing = this.missing()[0]
    if (missing || !picks.environment) {
      back()
      return missing?.fix()
    }
    const id = newId()
    const now = new Date().toISOString()
    const first = text.split('\n')[0]!
    const blank = { phase: null, steps: null, run: null, error: null, durationMs: null, createdAt: now }
    const chatId = `pending-${id}`
    // The thread opens at once with the message in it; the server catches up behind it.
    const task: Task = {
      id,
      title: first.length > 80 ? `${first.slice(0, 79)}…` : first,
      status: 'RUNNING',
      repoFullName: picks.environment.repos[0]?.fullName ?? '',
      environmentId: picks.environment.id,
      archived: false,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      sandboxCredentialId: picks.sandboxKey!.id,
      agentCredentialId: picks.agentKey!.id,
      model: picks.model?.id ?? null,
      effort: picks.effort || null,
      sandbox: null,
      chats: [{ id: chatId, number: 0, title: null, status: 'RUNNING', agentCredentialId: null, model: null, effort: null }],
      messages: [
        {
          ...blank,
          id: `${chatId}-prompt`,
          chatId,
          role: 'USER',
          status: 'DONE',
          content: text,
          attachments: files.map((file) => ({ id: '', name: file.name, mime: file.mime, size: file.size })),
        },
        { ...blank, id: `${chatId}-reply`, chatId, role: 'AGENT', status: 'RUNNING', content: '', phase: 'Starting' },
      ],
    }
    data.task(id).set(task)
    const pinned = data.tasks.data?.filter((one) => one.pinned).length ?? 0
    data.tasks.change((list) => [...list.slice(0, pinned), task, ...list.slice(pinned)])
    savePrefs({ draft: '' })
    this.app.pages.task(id)
    try {
      const made = await api.post<Task>(
        '/tasks',
        {
          id,
          ...placeOf(picks),
          prompt: text,
          model: picks.model?.id,
          effort: picks.effort || undefined,
          access: prefs.access,
          attachments: files.length ? files.map(({ name, mime, base64 }) => ({ name, mime, base64 })) : undefined,
        },
        60_000,
      )
      data.task(id).set(made)
      void data.tasks.again()
    } catch (error) {
      data.tasks.change((list) => list.filter((one) => one.id !== id))
      savePrefs({ draft: text })
      // Back here with the message as it was, if they're still looking at it.
      if (this.app.view?.taskId === id) this.app.pages.newTask()
      if (error instanceof ApiError && error.code === 'license_required') return planNeeded(this.app)
      this.app.read('Couldn’t start the task', () => [messageOf(error)])
    }
  }
}

/** Lunal's own commands, typed anywhere. */
export const appCommands = (app: App): SlashCommand[] => [
  { name: 'new', about: 'Start a new task', run: () => app.pages.newTask() },
  { name: 'threads', about: 'Find a thread', run: () => app.pickThread() },
  { name: 'settings', about: 'Connections, environments, defaults', run: () => app.pages.settings() },
  { name: 'keys', about: 'Every key and command', run: () => app.pages.help() },
  { name: 'quit', about: 'Close Lunal; agents keep working', run: () => app.quit() },
]
