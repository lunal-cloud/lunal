import type { RequestReply, RunState, UserRequest } from '@lunal/shared'
import { finalReply } from '@lunal/shared'
import { api, messageOf, SLOW } from '../api/client.js'
import type { Task, TaskChat, TaskMessage } from '../api/types.js'
import { prefs, savedAccount } from '../config.js'
import { data, filesChanged, LiveChat, newId, optimistic } from '../data.js'
import { chord, type Key } from '../tui/keys.js'
import { blue, bold, dim, green, pink, red, selected, spin, yellow } from '../tui/style.js'
import type { Frame } from '../tui/terminal.js'
import { clean, clip, fit, oneLine, width, wrap } from '../tui/text.js'
import { header, type App, type View } from './app.js'
import { Chips, Composer, type SlashCommand } from './composer.js'
import { ChangesView } from './changes.js'
import { FilesView } from './files.js'
import { appCommands } from './home.js'
import { nextAccess, pickAccess, pickAgent, pickEffort, pickModel } from './menus.js'
import type { PickItem } from './overlays.js'
import { accessLabel, agentFor, agentLabel, commandsOf, effortLabel, effortsOf, modelOf } from './picks.js'
import { messageLines, yours, type ChatLine } from './steps.js'
import type { Attachment } from './system.js'
import { openTerminal } from './terminal-session.js'

interface Steer {
  id: string
  text: string
  files: string[]
}
/** What's kept of a chat while Lunal is open: its draft, its picks, what was sent to it meanwhile. */
interface ChatState {
  composer: Composer
  pick: { agent?: string; model?: string; effort?: string }
  steering: Steer[]
}
const states = new Map<string, ChatState>()
/** Chats that exist here but not at the server yet. */
const pending = (id: string | undefined) => !id || id.startsWith('pending-')

const PREPARE_AFTER_MS = 400
const PREPARE_EVERY_MS = 60_000
/** A question shows this long before keys answer it: they may have been meant for the box. */
const ANSWER_AFTER_MS = 500

export class TaskView implements View {
  private chatId: string | null = null
  private live: LiveChat | null = null
  /** Messages whose work is unfolded (or folded, when everything is unfolded). */
  private toggled = new Set<string>()
  private allOpen = false
  /** Lines up from the end; 0 follows the reply as it's written. */
  private up = 0
  private total = 0
  private room = 0
  private shownLines: ChatLine[] = []
  private chips = new Chips()
  private boxRow = { top: 0, suggestions: 0, first: 0 }
  private tabPlaces: { from: number; to: number; id: string }[] = []
  private request: { id: string; since: number; at: number; chosen: Set<string>; sending: boolean } | null = null
  private requestRows: { row: number; option: number }[] = []
  private stopAt = 0
  private stopping = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private asked = { key: '', at: 0 }
  /** The shell last opened from here. */
  private shell: string | null = null
  private wasRunning = false

  constructor(
    private readonly app: App,
    readonly taskId: string,
    chatId?: string,
    /** Opens on this message, in place of the latest. */
    private find?: string,
  ) {
    this.chatId = chatId ?? null
  }

  get task() {
    return data.task(this.taskId).data
  }
  get title() {
    return this.task?.title ?? data.tasks.data?.find((task) => task.id === this.taskId)?.title ?? 'Thread'
  }

  shown() {
    const query = data.task(this.taskId)
    const { task } = this
    // A task still on its way to the server isn't there to ask for.
    if (!task?.chats.some((chat) => pending(chat.id))) query.keepWithin(2000)
  }

  closed() {
    this.live?.close()
    this.live = null
    if (this.timer) clearTimeout(this.timer)
  }

  private chat(task: Task): TaskChat | undefined {
    const picked = task.chats.find((chat) => chat.id === this.chatId)
    if (picked) return picked
    // The first chat's own id came from the server meanwhile: the draft goes with it.
    const first = task.chats[0]
    if (this.chatId && pending(this.chatId) && first) {
      const draft = states.get(this.chatId)
      if (draft && !states.has(first.id)) states.set(first.id, draft)
      states.delete(this.chatId)
    }
    const next = this.chatId
      ? first
      : (task.chats.findLast((chat) => chat.status === 'RUNNING') ??
        // The one last written in.
        task.chats.find((chat) => chat.id === task.messages.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.chatId) ??
        first)
    this.chatId = next?.id ?? null
    return next
  }

  private state(chatId: string): ChatState {
    let state = states.get(chatId)
    if (!state) {
      const composer: Composer = new Composer({
        placeholder: () => '',
        commands: () => [],
        onSend: () => {},
        onError: () => {},
        draw: () => {},
      })
      states.set(chatId, (state = { composer, pick: {}, steering: [] }))
      const { task } = this
      composer.remember(
        (task?.messages ?? []).filter((message) => message.chatId === chatId && message.role === 'USER').map((message) => message.content),
      )
    }
    // The box may have been made for an older visit to this thread.
    Object.assign(state.composer.options, {
      placeholder: () => this.placeholder(),
      commands: () => this.slash(),
      files: () => data.fileIndex(this.taskId).get()?.paths,
      onSend: (text: string, files: Attachment[], now: boolean) => void this.send(text, files, now),
      onType: () => this.typed(),
      onError: (message: string) => this.app.say(message, 'error'),
      draw: () => this.app.draw(),
    })
    return state
  }

  private placeholder() {
    const { task } = this
    if (task?.archived) return 'This thread is archived: /unarchive to go on'
    if (this.waiting()?.kind === 'text') return 'Your answer'
    return this.running ? 'Say something while it works' : 'What’s next?'
  }

  private picks(task: Task, chat: TaskChat | undefined) {
    const own = chat ? this.state(chat.id).pick : {}
    const agentId = own.agent ?? chat?.agentCredentialId ?? task.agentCredentialId
    const agent = agentFor(agentId)
    const model = modelOf(agent, own.model ?? chat?.model ?? task.model)
    return { agentId, agent, model, ...effortsOf(agent, model, own.effort ?? chat?.effort ?? task.effort) }
  }

  private messages(task: Task) {
    return task.messages.filter((message) => message.chatId === this.chatId)
  }
  get running() {
    const { task } = this
    return !!task && this.messages(task).some((message) => message.status === 'RUNNING')
  }

  // --- Keeping up ---

  /** Follows the reply being written, and looks at the task as often as what it's doing needs. */
  private follow(task: Task) {
    const reply = this.messages(task).findLast((message) => message.role === 'AGENT' && message.status === 'RUNNING')
    if (this.live && this.live.messageId !== reply?.id) {
      this.live.close()
      this.live = null
    }
    if (reply && !this.live && !pending(reply.chatId) && !reply.id.startsWith('pending-'))
      this.live = new LiveChat(this.taskId, reply.chatId, reply.id, (run) => this.ended(reply.id, run))
    const query = data.task(this.taskId)
    if (task.chats.some((chat) => pending(chat.id)) || task.messages.some((message) => message.id.startsWith('pending-'))) return
    if (reply) query.keepWithin(this.live?.run ? 10_000 : 1500)
    else if (task.naming || task.status === 'RUNNING') query.keepWithin(3000)
    if (this.wasRunning && !reply) filesChanged(this.taskId)
    this.wasRunning = !!reply
  }

  /** The reply is done: shown as it ended, before the server's copy is read. */
  private ended(messageId: string, run: RunState | null) {
    this.stopping = false
    if (run && run.status !== 'running')
      data.task(this.taskId).change((task) => ({
        ...task,
        messages: task.messages.map((message) =>
          message.id === messageId
            ? {
                ...message,
                status: run.status === 'failed' ? 'FAILED' : 'DONE',
                run,
                content: finalReply(run),
                error: run.error ?? null,
                durationMs: (run.endedAt ?? Date.now()) - run.startedAt,
              }
            : message,
        ),
      }))
    void data.task(this.taskId).again()
    void data.tasks.again()
    filesChanged(this.taskId)
  }

  private waiting(): UserRequest | undefined {
    return this.live?.run?.waiting[0]
  }

  // --- Drawing ---

  render(columns: number, rows: number, focused: boolean): Frame {
    const query = data.task(this.taskId)
    const task = query.data && query.data.chats.some((chat) => pending(chat.id)) ? query.data : query.get()
    if (!task) {
      const text = query.error ? [red(query.error), '', dim('esc goes back')] : [`${spin()} ${dim('Opening the thread')}`]
      return { lines: [header(bold(oneLine(this.title)), '', columns), '', ...text.map((line) => `  ${line}`)] }
    }
    const chat = this.chat(task)
    this.live?.fold()
    this.follow(task)
    const wide = Math.min(columns - 4, 110)
    const x = Math.max(2, Math.floor((columns - wide) / 2))
    const pad = ' '.repeat(x)

    const head = [this.head(task, columns)]
    if (task.chats.length > 1) head.push(this.tabs(task, columns))
    else this.tabPlaces = []
    head.push('')

    const card = this.card(wide, rows)
    const box = chat
      ? this.state(chat.id).composer.render(wide, Math.max(3, Math.floor(rows / 4)), {
          focused: focused && this.chips.at === null,
          under: this.under(task, chat, wide),
        })
      : { lines: [], cursor: undefined, suggestions: 0, first: 0 }
    const bottom = [...card, ...box.lines]
    this.room = Math.max(1, rows - head.length - bottom.length)

    const lines = this.lines(task, chat, wide)
    if (this.find && this.findLine >= 0) {
      this.up = Math.max(0, lines.length - this.findLine - this.room + 2)
      this.find = undefined
      this.total = lines.length
    }
    // Reading further up stays put as more comes in below.
    if (this.up > 0) this.up += Math.max(0, lines.length - this.total)
    this.total = lines.length
    this.up = Math.max(0, Math.min(this.up, lines.length - this.room))
    const end = lines.length - this.up
    this.shownLines = lines.slice(Math.max(0, end - this.room), end)
    const body = this.shownLines.map((line) => line.text)
    while (body.length < this.room) body.push('')
    this.headRows = head.length
    this.boxRow = { top: head.length + this.room + card.length, suggestions: box.suggestions, first: box.first }
    this.requestRows = this.requestRows.map(({ row, option }) => ({ row: row + head.length + this.room, option }))
    if (this.up) body[this.room - 1] = `${' '.repeat(Math.max(0, Math.floor(wide / 2) - 10))}${selected(` ↓ ${this.up} more lines `)}`
    return {
      lines: [...head, ...[...body, ...bottom].map((line) => pad + line)],
      cursor: box.cursor && { x: box.cursor.x + x, y: box.cursor.y + this.boxRow.top },
    }
  }
  private headRows = 0
  /** Where the message being looked for starts. */
  private findLine = -1

  private head(task: Task, columns: number) {
    const repos = task.sandbox?.repos ?? []
    const repo = repos[0]
    const where = [
      repo ? `${repo.fullName.split('/').pop()} ⎇ ${repo.branch}` : task.repoFullName.split('/').pop(),
      repos.length > 1 ? `+${repos.length - 1}` : '',
    ]
    const pull = repos.some((one) => one.pullRequestUrl) ? green('PR') : ''
    const state = task.archived
      ? yellow('archived')
      : task.sandbox?.status === 'STOPPED'
        ? dim('asleep')
        : task.sandbox?.status === 'ERROR'
          ? red('sandbox error')
          : ''
    return header(
      `${task.pinned ? pink('◆ ') : ''}${bold(oneLine(task.title))}`,
      [state, pull, dim(where.filter(Boolean).join(' '))].filter(Boolean).join('  '),
      columns,
    )
  }

  private tabs(task: Task, columns: number) {
    this.tabPlaces = []
    let out = ' '
    for (const chat of task.chats) {
      const mark = chat.status === 'RUNNING' ? `${spin()} ` : ''
      const text = ` ${mark}${clip(oneLine(chat.title ?? agentLabel(chat.agentCredentialId ?? task.agentCredentialId)), 24)} `
      if (width(out) + width(text) > columns - 2) break
      this.tabPlaces.push({ from: width(out), to: width(out) + width(text), id: chat.id })
      out += (chat.id === this.chatId ? selected(bold(text)) : dim(text)) + ' '
    }
    return out
  }

  private isOpen(id: string) {
    return this.toggled.has(id) !== this.allOpen
  }

  private lines(task: Task, chat: TaskChat | undefined, wide: number): ChatLine[] {
    const out: ChatLine[] = []
    for (const message of this.messages(task)) {
      if (message.id === this.find) {
        this.findLine = out.length
        this.toggled.add(message.id)
      }
      const live = this.live?.messageId === message.id && message.status === 'RUNNING' ? this.live.run : null
      if (message.role === 'AGENT' && message.status === 'RUNNING' && !live && !message.run) {
        out.push({ text: `${spin()} ${dim(`${message.phase ?? 'Starting'}…`)}` }, { text: '' })
        continue
      }
      // A run at work shows its latest steps in full; unfolding shows all of each.
      for (const line of messageLines(message, live, wide, this.isOpen(message.id))) out.push(line)
      const run = live ?? message.run
      if (live && !live.waiting.length) {
        const busy = live.steps.some((step) => step.state === 'running')
        if (!busy || this.stopping) out.push({ text: `${spin()} ${dim(this.stopping ? 'Stopping…' : 'Working…')}` }, { text: '' })
      }
      const shownIds = new Set(run?.steps.filter((step) => step.kind === 'steer').map((step) => step.id))
      if (chat && shownIds.size) {
        const state = this.state(chat.id)
        if (state.steering.some((steer) => shownIds.has(steer.id)))
          state.steering = state.steering.filter((steer) => !shownIds.has(steer.id))
      }
    }
    if (chat)
      for (const steer of this.state(chat.id).steering)
        out.push(...[...yours(steer.text, steer.files, wide), dim('  Sending…'), ''].map((text) => ({ text })))
    if (!out.length)
      out.push(
        ...wrap(dim('A new chat in the same sandbox: it sees the same files, and starts with a clean memory.'), wide).map((text) => ({
          text,
        })),
      )
    return out
  }

  private under(task: Task, chat: TaskChat, wide: number) {
    const picks = this.picks(task, chat)
    const limit = data.credentials.data
      ?.find((key) => key.id === picks.agentId)
      ?.limits?.windows.toSorted((a, b) => b.usedPercent - a.usedPercent)[0]
    const usage = (this.live?.run ?? this.messages(task).findLast((message) => message.run)?.run)?.usage
    const context =
      usage?.contextTokens && usage.contextLimit ? `${Math.round((usage.contextTokens / usage.contextLimit) * 100)}% context` : ''
    const right = [limit && limit.usedPercent >= 75 ? yellow(`${limit.label} ${Math.round(limit.usedPercent)}%`) : '', dim(context)]
      .filter(Boolean)
      .join('  ')
    return this.chips.render(
      [
        { label: agentLabel(picks.agentId), open: () => this.pickAgent() },
        { label: picks.model?.label ?? 'Model', open: () => this.pickModel() },
        ...(picks.effort ? [{ label: effortLabel(picks.effort), open: () => this.pickEffort() }] : []),
        { label: accessLabel(), open: () => pickAccess(this.app) },
      ],
      wide,
      right ? `${right} ` : '',
    )
  }

  /** What the agent is waiting to be told. */
  private card(wide: number, rows: number): string[] {
    this.requestRows = []
    const request = this.waiting()
    if (!request) {
      this.request = null
      return []
    }
    if (this.request?.id !== request.id) this.request = { id: request.id, since: Date.now(), at: 0, chosen: new Set(), sending: false }
    const state = this.request
    const inner = wide - 4
    const more = (this.live?.run?.waiting.length ?? 1) - 1
    const lines: string[] = []
    const title =
      request.kind === 'permission'
        ? { shell: 'Run this command?', edit: 'Make this change?', tool: 'Use this tool?', other: 'Allow this?' }[request.action]
        : request.question
    lines.push(...wrap(`${yellow('?')} ${bold(clean(title))}${more > 0 ? dim(`  +${more} more`) : ''}`, inner))
    if (request.kind === 'permission') {
      if (request.detail) lines.push(...wrap(dim(clean(request.detail)), inner).slice(0, 4))
      const summary = wrap(request.action === 'shell' ? blue(clean(request.summary)) : clean(request.summary), inner - 2)
      const most = Math.max(3, Math.floor(rows / 3))
      lines.push(...summary.slice(0, most).map((line) => `  ${line}`))
      // All of it can be read before saying yes.
      if (summary.length > most) lines.push(dim(`  ⋯ ${summary.length - most} more lines: press v to read it all`))
    }
    const options = this.options(request)
    if (options.length) lines.push('')
    options.forEach((option, index) => {
      const box = request.kind === 'choice' && request.multiple && option.id ? (state.chosen.has(option.id) ? pink('◉ ') : '○ ') : ''
      const text = fit(`${index + 1}. ${box}${oneLine(option.label)}${option.hint ? dim(`  ${oneLine(option.hint)}`) : ''}`, inner)
      this.requestRows.push({ row: lines.length + 1, option: index })
      lines.push(index === state.at ? selected(text) : text)
    })
    if (state.sending) lines.push(`${spin()} ${dim('Telling the agent')}`)
    const border = yellow
    return [
      border(`╭${'─'.repeat(wide - 2)}╮`),
      ...lines.map((line) => `${border('│')} ${fit(line, inner)} ${border('│')}`),
      border(`╰${'─'.repeat(wide - 2)}╯`),
    ]
  }

  private options(request: UserRequest): { id: string; label: string; hint?: string }[] {
    if (request.kind === 'permission')
      return [
        { id: 'allow', label: 'Allow' },
        { id: 'allow-always', label: 'Always allow' },
        { id: 'deny', label: 'Deny' },
      ]
    if (request.kind === 'choice') return request.multiple ? [...request.options, { id: '', label: 'Send' }] : request.options
    return []
  }

  private choose(request: UserRequest, index: number) {
    const option = this.options(request)[index]
    const state = this.request
    if (!option || !state || state.sending) return
    state.at = index
    if (request.kind === 'permission') return void this.reply(request, { kind: 'permission', decision: option.id as 'allow' })
    if (request.kind !== 'choice') return
    if (!request.multiple) return void this.reply(request, { kind: 'choice', chosen: [option.id] })
    if (!option.id)
      return state.chosen.size
        ? void this.reply(request, { kind: 'choice', chosen: [...state.chosen] })
        : this.app.say('Choose at least one first.')
    if (!state.chosen.delete(option.id)) state.chosen.add(option.id)
  }

  private async reply(request: UserRequest, reply: RequestReply) {
    const run = this.live?.run
    const state = this.request
    if (!run || !state) return
    state.sending = true
    try {
      await api.post(`/tasks/${this.taskId}/chats/${this.chatId}/reply`, { requestId: request.id, runId: run.id, reply })
    } catch (error) {
      state.sending = false
      this.app.say(messageOf(error), 'error')
      if (reply.kind === 'text' && this.chatId) this.state(this.chatId).composer.editor.set(reply.text)
    }
    this.app.draw()
  }

  // --- Sending ---

  private typed() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.prepare(), PREPARE_AFTER_MS)
  }

  /** While a follow-up is typed, its sandbox is woken and its agent started. Only makes it quicker. */
  private prepare() {
    const { task } = this
    const chat = task && this.chat(task)
    if (
      !task ||
      !chat ||
      pending(chat.id) ||
      this.running ||
      task.archived ||
      !data.settings.data?.prepareAhead ||
      !this.state(chat.id).composer.text.trim()
    )
      return
    const picks = this.picks(task, chat)
    const body = {
      chatId: chat.id,
      model: picks.model?.id,
      effort: picks.effort || undefined,
      access: prefs.access,
      agentCredentialId: picks.agentId,
    }
    const key = JSON.stringify(body)
    if (this.asked.key === key && Date.now() - this.asked.at < PREPARE_EVERY_MS) return
    this.asked = { key, at: Date.now() }
    void api.post(`/tasks/${this.taskId}/prepare`, body).catch(() => {})
  }

  private async send(text: string, files: Attachment[], now: boolean) {
    const { task } = this
    const chat = task && this.chat(task)
    if (!task || !chat) return
    const state = this.state(chat.id)
    const restore = (why: string) => {
      state.composer.editor.set(state.composer.text ? `${text}\n${state.composer.text}` : text)
      state.composer.attachments = [...files, ...state.composer.attachments].slice(0, 10)
      this.app.say(why, 'error')
    }
    if (task.archived) return restore('This thread is archived. /unarchive brings it back.')
    if (pending(chat.id)) return restore('The task is still starting. Send it in a moment.')
    const request = this.waiting()
    if (request?.kind === 'text') return void this.reply(request, { kind: 'text', text })
    this.up = 0
    const picks = this.picks(task, chat)
    const steerId = this.running ? crypto.randomUUID() : undefined
    const query = data.task(this.taskId)
    const mine = `pending-${newId()}`
    if (steerId) state.steering.push({ id: steerId, text, files: files.map((file) => file.name) })
    else {
      const blank = {
        phase: null,
        steps: null,
        run: null,
        error: null,
        durationMs: null,
        createdAt: new Date().toISOString(),
        chatId: chat.id,
      }
      const asked: TaskMessage = {
        ...blank,
        id: mine,
        role: 'USER',
        status: 'DONE',
        content: text,
        attachments: files.map((file) => ({ id: '', name: file.name, mime: file.mime, size: file.size })),
      }
      query.change((one) => ({
        ...one,
        status: 'RUNNING',
        messages: [
          ...one.messages,
          asked,
          { ...blank, id: `${mine}-reply`, role: 'AGENT', status: 'RUNNING', content: '', phase: 'Starting' },
        ],
      }))
      data.tasks.change((list) => list.map((one) => (one.id === task.id ? { ...one, status: 'RUNNING' } : one)))
    }
    try {
      const sent = await api.postFull<{ data: Task; steered: boolean }>(
        `/tasks/${this.taskId}/messages`,
        {
          prompt: text,
          chatId: chat.id,
          model: picks.model?.id,
          effort: picks.effort || undefined,
          access: prefs.access,
          agentCredentialId: picks.agentId,
          attachments: files.length ? files.map(({ name, mime, base64 }) => ({ name, mime, base64 })) : undefined,
          steerId,
          now: (now && !!steerId) || undefined,
        },
        60_000,
      )
      if (!sent.steered) state.steering = state.steering.filter((steer) => steer.id !== steerId)
      query.set(sent.data)
      void data.tasks.again()
    } catch (error) {
      state.steering = state.steering.filter((steer) => steer.id !== steerId)
      if (!steerId) {
        query.change((one) => ({ ...one, status: 'IDLE', messages: one.messages.filter((message) => !message.id.startsWith(mine)) }))
        void query.again()
      }
      restore(messageOf(error))
    }
  }

  private async stop() {
    if (!this.running || this.stopping) return
    this.stopping = true
    await this.app.attempt(() => api.post(`/tasks/${this.taskId}/stop`, { chatId: this.chatId })).then(() => data.task(this.taskId).again())
    this.stopping = false
    this.app.draw()
  }

  // --- What it can do ---

  private pickAgent() {
    const { task } = this
    const chat = task && this.chat(task)
    if (!task || !chat) return
    const picks = this.picks(task, chat)
    // A chat stays with its agent once it has begun: another login of it can take over, another agent can't.
    const begun = this.messages(task).length > 0
    pickAgent(
      this.app,
      picks.agentId,
      (agent) => {
        const was = data.credentials.data?.find((key) => key.id === picks.agentId)?.provider
        const same = data.credentials.data?.find((key) => key.id === agent)?.provider === was
        this.state(chat.id).pick = same ? { ...this.state(chat.id).pick, agent } : { agent }
      },
      { only: begun ? picks.agent?.id : undefined },
    )
  }
  private pickModel() {
    const { task } = this
    const chat = task && this.chat(task)
    if (!task || !chat) return
    const picks = this.picks(task, chat)
    pickModel(this.app, picks.agent?.models ?? [], picks.model?.id, (model) => (this.state(chat.id).pick.model = model))
  }
  private pickEffort() {
    const { task } = this
    const chat = task && this.chat(task)
    if (!task || !chat) return
    const picks = this.picks(task, chat)
    pickEffort(this.app, picks.efforts, picks.effort, (effort) => (this.state(chat.id).pick.effort = effort))
  }

  private async newChat() {
    const { task } = this
    if (!task || task.chats.some((chat) => pending(chat.id))) return
    const id = newId()
    const last = this.chat(task)
    const blank: TaskChat = {
      id,
      number: Math.max(0, ...task.chats.map((chat) => chat.number)) + 1,
      title: null,
      status: 'IDLE',
      agentCredentialId: last?.agentCredentialId ?? null,
      model: last?.model ?? null,
      effort: last?.effort ?? null,
    }
    const before = this.chatId
    this.chatId = id
    this.up = 0
    const made = await this.app.attempt(() =>
      optimistic(
        data.task(this.taskId),
        (one) => ({ ...one, chats: [...one.chats, blank] }),
        () => api.post(`/tasks/${this.taskId}/chats`, { id }),
      ),
    )
    if (made === undefined) this.chatId = before
    else void data.task(this.taskId).again()
  }

  private closeChat() {
    const { task } = this
    const chat = task && this.chat(task)
    if (!task || !chat) return
    if (task.chats.length < 2) return this.app.say('This is the thread’s only chat. /delete deletes the thread.')
    const go = async () => {
      const index = task.chats.indexOf(chat)
      this.chatId = (task.chats[index - 1] ?? task.chats[index + 1])!.id
      await optimistic(
        data.task(this.taskId),
        (one) => ({
          ...one,
          chats: one.chats.filter((other) => other.id !== chat.id),
          messages: one.messages.filter((message) => message.chatId !== chat.id),
        }),
        () => api.delete(`/tasks/${this.taskId}/chats/${chat.id}`),
      )
    }
    if (!this.messages(task).length) return void this.app.attempt(go)
    this.app.confirm({
      title: 'Delete this chat?',
      text: 'Its conversation goes. The thread and its files stay.',
      action: 'Delete',
      danger: true,
      onConfirm: go,
    })
  }

  private stepChat(by: number) {
    const chats = this.task?.chats ?? []
    if (chats.length < 2) return
    const index = chats.findIndex((chat) => chat.id === this.chatId)
    this.chatId = chats[(index + by + chats.length) % chats.length]!.id
    this.up = 0
  }

  private ready() {
    const { task } = this
    if (task?.sandbox && task.sandbox.status !== 'STARTING' && !task.chats.some((chat) => pending(chat.id))) return true
    this.app.say('Its sandbox is still starting. Try again in a moment.')
    return false
  }

  private async terminal(another = false) {
    if (!this.ready()) return
    const open = async (id: string) => {
      this.shell = id
      const { ended, error } = await openTerminal(this.app, this.taskId, id)
      if (ended && this.shell === id) this.shell = null
      if (error) this.app.say(error, 'error')
      filesChanged(this.taskId)
    }
    if (another) return open(crypto.randomUUID())
    const list = (await this.app.attempt(() => api.get<{ id: string; kind: string }[]>(`/tasks/${this.taskId}/terminals`))) ?? null
    if (!list) return
    if (!list.length) return open(crypto.randomUUID())
    if (list.length === 1) return open(list[0]!.id)
    this.app.pick({
      title: 'Terminals',
      items: () => [
        ...list.map((one, i) => ({
          label: `Terminal ${i + 1}`,
          hint: one.kind === 'agent' ? 'the agent’s' : '',
          current: one.id === this.shell,
          run: () => void open(one.id),
        })),
        { label: 'New terminal', run: () => void open(crypto.randomUUID()) },
      ],
    })
  }

  private preview(port?: string) {
    if (!this.ready()) return
    const go = async (typed: string) => {
      const number = Number(typed)
      if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new Error('A port is a number from 1 to 65535.')
      const { url } = await api.post<{ url: string }>(`/tasks/${this.taskId}/preview`, { port: number }, SLOW)
      await this.app.browse(url, `Port ${number} is open in your browser`)
    }
    if (port) return void this.app.attempt(() => go(port))
    this.app.ask('Open a port in your browser', {
      placeholder: '3000',
      text: 'What’s running in the sandbox, at a private link.',
      action: 'Open',
      onSubmit: go,
    })
  }

  /** The task in the web app: for what a terminal can't show. */
  private inBrowser(what: string) {
    const web = savedAccount()?.web
    if (web) void this.app.browse(`${web.replace(/\/$/, '')}/tasks/${this.taskId}`, what)
  }

  private copyReply() {
    const { task } = this
    const last = task && this.messages(task).findLast((message) => message.role === 'AGENT' && (message.content || message.run))
    const text = last && ((last.run && finalReply(last.run)) || last.content)
    if (text) this.app.copy(text, 'Reply')
    else this.app.say('There’s no reply to copy yet.')
  }

  private pullRequest() {
    const repos = this.task?.sandbox?.repos ?? []
    const open = repos.filter((repo) => repo.pullRequestUrl)
    if (open[0]) return void this.app.browse(open[0].pullRequestUrl!, 'Opened the pull request')
    if (!this.ready()) return
    this.app.open(new ChangesView(this.app, this.taskId))
    this.app.say('Commit and push here, then p opens the pull request')
  }

  private actions(): { name: string; about: string; run: (rest?: string) => void }[] {
    const { task } = this
    if (!task) return []
    return [
      ...(this.running ? [{ name: 'stop', about: 'Stop the agent', run: () => void this.stop() }] : []),
      {
        name: 'files',
        about: 'The sandbox’s files: read, edit, search',
        run: () => this.ready() && this.app.open(new FilesView(this.app, this.taskId)),
      },
      {
        name: 'changes',
        about: 'What changed: review, commit, push',
        run: () => this.ready() && this.app.open(new ChangesView(this.app, this.taskId)),
      },
      { name: 'terminal', about: 'A shell in the sandbox', run: () => void this.terminal() },
      { name: 'newterminal', about: 'One more shell', run: () => void this.terminal(true) },
      { name: 'preview', about: 'Open a port in your browser', run: (port) => this.preview(port) },
      { name: 'pr', about: 'Open the pull request', run: () => this.pullRequest() },
      {
        name: 'desktop',
        about: 'The sandbox’s desktop, in your browser',
        run: () => this.inBrowser('Opened in your browser: pick Desktop at the top'),
      },
      { name: 'chat', about: 'Another chat in this sandbox', run: () => void this.newChat() },
      { name: 'closechat', about: 'Delete this chat', run: () => this.closeChat() },
      { name: 'agent', about: 'Which agent or login answers', run: () => this.pickAgent() },
      { name: 'model', about: 'The agent’s model', run: () => this.pickModel() },
      { name: 'effort', about: 'How hard it thinks', run: () => this.pickEffort() },
      { name: 'access', about: 'What it may do without asking', run: () => pickAccess(this.app) },
      { name: 'attach', about: 'Add a file: /attach path', run: (path) => this.attach(path) },
      { name: 'copy', about: 'Copy the last reply', run: () => this.copyReply() },
      { name: 'web', about: 'Open this thread in the web app', run: () => this.inBrowser('Opened in your browser') },
      ...taskActions(this.app, task),
    ]
  }

  private attach(path?: string) {
    const composer = this.chatId ? this.state(this.chatId).composer : null
    if (!composer) return
    if (path) return void composer.attach(path)
    this.app.ask('Attach a file', {
      placeholder: '~/Desktop/screenshot.png',
      text: 'Or drop a picture here, or press ctrl+v with one copied.',
      action: 'Attach',
      onSubmit: (typed) => composer.attach(typed),
    })
  }

  private slash(): SlashCommand[] {
    const { task } = this
    return [
      ...this.actions(),
      ...appCommands(this.app),
      ...(task ? commandsOf(this.picks(task, this.chat(task)).agentId).map(({ name, description }) => ({ name, about: description })) : []),
    ]
  }

  commands(): PickItem[] {
    return this.actions().map(({ name, about, run }) => ({
      label: name.charAt(0).toUpperCase() + name.slice(1),
      hint: about,
      section: 'This thread',
      run: () => run(),
    }))
  }

  hints(): [string, string][] {
    const request = this.waiting()
    if (request && request.kind !== 'text')
      return [
        ['↑↓ enter', 'answer'],
        ['esc esc', 'stop'],
      ]
    return [
      ['enter', this.running ? 'steer' : 'send'],
      ...(this.running
        ? ([
            ['ctrl+s', 'send now'],
            ['esc esc', 'stop'],
          ] as [string, string][])
        : []),
      ['ctrl+t', 'terminal'],
      ['ctrl+g', 'changes'],
      ['ctrl+f', 'files'],
      ['ctrl+o', this.allOpen ? 'fold' : 'unfold'],
      ['tab', 'threads'],
    ]
  }

  key(event: Key): boolean {
    const name = chord(event)
    const { task } = this
    if (!task || !this.chatId) return false
    const { composer } = this.state(this.chatId)
    const request = this.waiting()
    const answering = request && request.kind !== 'text' && !composer.text && this.chips.at === null
    if (answering && this.request) {
      const count = this.options(request).length
      const digit = /^[1-9]$/.test(name) ? Number(name) - 1 : -1
      if (name === 'up' || name === 'down') {
        this.request.at = (this.request.at + (name === 'up' ? -1 : 1) + count) % count
        return true
      }
      if (name === 'v' && request.kind === 'permission') {
        this.app.read('What it asks to do', (columns) =>
          wrap(clean([request.summary, request.detail].filter(Boolean).join('\n\n')), columns),
        )
        return true
      }
      const index = name === 'enter' || (name === 'space' && request.kind === 'choice' && request.multiple) ? this.request.at : digit
      if (index >= 0 && index < count) {
        if (Date.now() - this.request.since > ANSWER_AFTER_MS) this.choose(request, index)
        return true
      }
    }
    if (this.chips.key(event)) return true
    switch (name) {
      case 'ctrl+t':
        void this.terminal()
        return true
      case 'ctrl+g':
        if (this.ready()) this.app.open(new ChangesView(this.app, this.taskId))
        return true
      case 'ctrl+f':
        if (this.ready()) this.app.open(new FilesView(this.app, this.taskId))
        return true
      case 'ctrl+y':
        this.copyReply()
        return true
      case 'ctrl+o':
        this.allOpen = !this.allOpen
        this.toggled.clear()
        return true
      case 'pageup':
        this.up += this.room - 2
        return true
      case 'pagedown':
        this.up = Math.max(0, this.up - this.room + 2)
        return true
      case 'shift+up':
        this.up++
        return true
      case 'shift+down':
        this.up = Math.max(0, this.up - 1)
        return true
      case 'shift+tab':
        nextAccess(this.app)
        return true
      case 'ctrl+c':
        if (!composer.text) return false
        composer.editor.set('')
        return true
    }
    if (!composer.text) {
      if (name === 'shift+left' || name === 'shift+right') {
        this.stepChat(name === 'shift+left' ? -1 : 1)
        return true
      }
      if (name === 'home' || name === 'end') {
        this.up = name === 'home' ? Infinity : 0
        if (name === 'home') this.up = this.total
        return true
      }
    }
    if (composer.key(event)) return true
    if (name === 'esc') {
      if (this.up) {
        this.up = 0
        return true
      }
      if (!this.running) return false
      if (Date.now() - this.stopAt < 1500) void this.stop()
      else this.app.say('Press esc again to stop the agent')
      this.stopAt = Date.now()
      return true
    }
    if (name === 'down') {
      this.chips.at = 0
      return true
    }
    return false
  }

  paste(text: string) {
    if (this.chatId) this.state(this.chatId).composer.paste(text)
  }

  mouse(action: 'press' | 'up' | 'down', x: number, y: number) {
    if (action !== 'press') {
      this.up = Math.max(0, this.up + (action === 'up' ? 3 : -3))
      return
    }
    if (y === 1 && this.tabPlaces.length) {
      const tab = this.tabPlaces.find((place) => x >= place.from && x < place.to)
      if (tab) {
        this.chatId = tab.id
        this.up = 0
      }
      return
    }
    const line = this.shownLines[y - this.headRows]
    if (this.up && y === this.headRows + this.room - 1) this.up = 0
    else if (y >= this.headRows && y < this.headRows + this.room && line?.toggles) {
      if (!this.toggled.delete(line.toggles)) this.toggled.add(line.toggles)
    }
    const option = this.requestRows.find(({ row }) => row === y)
    const request = this.waiting()
    if (option && request) this.choose(request, option.option)
    const at = y - this.boxRow.top
    if (at < 0 || !this.chatId) return
    if (at < this.boxRow.suggestions) return this.state(this.chatId).composer.pressSuggestion(at + this.boxRow.first)
    const room = this.app.terminal.columns - (prefs.sidebar && this.app.terminal.columns >= 96 ? 33 : 0)
    const wide = Math.min(room - 4, 110)
    const lines = this.state(this.chatId).composer.render(wide, Math.max(3, Math.floor(this.app.terminal.rows / 4)), {
      focused: true,
      under: '',
    }).lines.length
    if (at === lines - 1) this.chips.press(x - Math.max(2, Math.floor((room - wide) / 2)))
  }
}

/** What can be done to a thread from anywhere it's listed. */
export const taskActions = (
  app: App,
  task: { id: string; title: string; pinned: boolean; archived: boolean },
): { name: string; about: string; run: (rest?: string) => void }[] => {
  const save = async (change: { title?: string; pinned?: boolean; archived?: boolean }) => {
    const query = data.task(task.id)
    if (query.data) query.change((one) => ({ ...one, ...change }))
    try {
      await optimistic(
        data.tasks,
        (list) =>
          change.archived
            ? list.filter((one) => one.id !== task.id)
            : list.map((one) => (one.id === task.id ? { ...one, ...change } : one)),
        () => api.patch(`/tasks/${task.id}`, change),
      )
    } catch (error) {
      void query.again()
      throw error
    }
    void data.tasks.again()
    void data.archived.again()
  }
  const leave = () => app.view?.taskId === task.id && app.pages.newTask()
  return [
    {
      name: 'rename',
      about: 'Rename the thread',
      run: (title) =>
        title
          ? void app.attempt(() => save({ title }))
          : app.ask('Rename', { value: task.title, action: 'Save', onSubmit: (typed) => save({ title: typed }) }),
    },
    {
      name: task.pinned ? 'unpin' : 'pin',
      about: task.pinned ? 'Take it from the top' : 'Keep it at the top',
      run: () => void app.attempt(() => save({ pinned: !task.pinned })),
    },
    {
      name: task.archived ? 'unarchive' : 'archive',
      about: task.archived ? 'Bring it back' : 'Put it away; its work is kept',
      run: () =>
        void app.attempt(
          async () => {
            await save({ archived: !task.archived })
            if (!task.archived) leave()
          },
          task.archived ? 'Back in your threads' : 'Archived. Find it in Settings',
        ),
    },
    {
      name: 'delete',
      about: 'Delete the thread and its sandbox',
      run: () =>
        app.confirm({
          title: 'Delete this thread?',
          text: `“${oneLine(task.title)}”, its chats and its sandbox go for good, with anything not pushed.`,
          action: 'Delete',
          danger: true,
          onConfirm: async () => {
            await optimistic(
              data.tasks,
              (list) => list.filter((one) => one.id !== task.id),
              () => api.delete(`/tasks/${task.id}`, undefined, SLOW),
            )
            void data.archived.again()
            leave()
          },
        }),
    },
  ]
}
