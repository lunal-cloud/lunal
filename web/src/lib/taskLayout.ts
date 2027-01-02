import api from '@/lib/api'

/*
 * What a task's page has open: its view, files, browser pages, terminals and
 * sidebar. Saved on the server with the task, so it opens the same way after a
 * refresh, in a new tab or on another device; and kept here, so going between
 * tasks doesn't wait for that. What the server hasn't got yet is in
 * localStorage too, for a page closed before it was sent.
 */

export type TaskView = 'chat' | 'editor' | 'browser' | 'desktop'
export type SidebarTab = 'files' | 'search' | 'changes' | 'terminal'

/** What the task's right panel can open. */
export type PanelTool = SidebarTab | Exclude<TaskView, 'chat'>

export interface TaskPanel {
  open: boolean
  /** The tab showing. Null with none open. */
  tool: PanelTool | null
  tabs: PanelTool[]
}

export interface SavedPage {
  id: string
  label: string
  icon: string | null
  /** Null for a new tab with nothing open yet. */
  address: string | null
}

export interface SavedTerminals {
  tabs: { id: number; number: number; sid: string }[]
  activeId: number
}

export interface TaskLayout {
  view: TaskView
  chatId: string | null
  files: { target: string; preview: boolean }[]
  activeFile: string | null
  pages: SavedPage[]
  activePage: string | null
  terminals: SavedTerminals | null
  /** The desktop was on. */
  desktop: boolean
  sidebar: { open: boolean; tab: SidebarTab }
  /** The right panel and its tabs. Absent from before it had them: then `view` and `sidebar` say what was open. */
  panel?: TaskPanel
}

/** As the server sends it with a task. */
export interface ServerLayout {
  savedAt: number
  state: unknown
}

const VIEWS: readonly unknown[] = ['chat', 'editor', 'browser', 'desktop']
const TABS: readonly unknown[] = ['files', 'search', 'changes', 'terminal']
const SID = /^[0-9a-f-]{36}$/i
const list = (value: unknown) =>
  Array.isArray(value) ? (value as Record<string, unknown>[]).filter((item) => item && typeof item === 'object') : []
const text = (value: unknown, max: number) => (typeof value === 'string' && value.length <= max ? value : null)

/** A layout made safe to use and to save: within the server's limits, and whole whatever version wrote it. Null if it isn't one. */
export const cleanLayout = (value: unknown): TaskLayout | null => {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const files = list(raw.files).flatMap((file) => {
    const target = text(file.target, 1100)
    return target ? [{ target, preview: file.preview === true }] : []
  })
  const pages = list(raw.pages).flatMap((page): SavedPage[] => {
    const id = text(page.id, 100)
    if (!id) return []
    return [
      {
        id,
        label: String(page.label ?? '').slice(0, 200) || 'New Tab',
        icon: text(page.icon, 2000),
        address: text(page.address, 2000) || null,
      },
    ]
  })
  const saved = (raw.terminals ?? {}) as Record<string, unknown>
  const terminals = list(saved.tabs).flatMap((tab) =>
    Number.isInteger(tab.id) && Number.isInteger(tab.number) && typeof tab.sid === 'string' && SID.test(tab.sid)
      ? [{ id: tab.id as number, number: tab.number as number, sid: tab.sid }]
      : [],
  )
  const sidebar = (raw.sidebar ?? {}) as Record<string, unknown>
  const activeOf = <T>(items: T[], idOf: (item: T) => unknown, active: unknown) =>
    (items.find((item) => idOf(item) === active) ?? items[0]) as T | undefined
  const keptFiles = files.slice(0, 50)
  const keptPages = pages.slice(0, 20)
  const keptTerminals = terminals.slice(0, 10)
  // A view with nothing in it would open empty: the chat instead.
  const view = VIEWS.includes(raw.view) && !(raw.view === 'browser' && !keptPages.length) ? (raw.view as TaskView) : 'chat'
  const rawPanel = raw.panel && typeof raw.panel === 'object' ? (raw.panel as Record<string, unknown>) : null
  const panelTabs = [...new Set(Array.isArray(rawPanel?.tabs) ? (rawPanel.tabs as unknown[]) : [])].filter(
    (tab): tab is PanelTool => tab !== 'chat' && (VIEWS.includes(tab) || TABS.includes(tab)) && !(tab === 'browser' && !keptPages.length),
  )
  return {
    view,
    chatId: text(raw.chatId, 100),
    files: keptFiles,
    activeFile: activeOf(keptFiles, (file) => file.target, raw.activeFile)?.target ?? null,
    pages: keptPages,
    activePage: activeOf(keptPages, (page) => page.id, raw.activePage)?.id ?? null,
    terminals: keptTerminals.length
      ? { tabs: keptTerminals, activeId: activeOf(keptTerminals, (tab) => tab.id, saved.activeId)!.id }
      : null,
    desktop: raw.desktop === true,
    sidebar: { open: sidebar.open === true, tab: TABS.includes(sidebar.tab) ? (sidebar.tab as SidebarTab) : 'files' },
    ...(rawPanel && {
      panel: { open: rawPanel.open === true, tool: activeOf(panelTabs, (tab) => tab, rawPanel.tool) ?? null, tabs: panelTabs },
    }),
  }
}

interface Entry {
  layout: TaskLayout
  /** The server's save this follows from (its `savedAt`): a later one there, from another device, wins. */
  base: number
  /** The server doesn't have it yet. */
  unsent: boolean
}

const entries = new Map<string, Entry>()
const storageKey = (taskId: string) => `lunal:task-layout:${taskId}`

const store = (taskId: string, entry: Entry) => {
  entries.set(taskId, entry)
  try {
    if (entry.unsent) localStorage.setItem(storageKey(taskId), JSON.stringify({ layout: entry.layout, base: entry.base }))
    else localStorage.removeItem(storageKey(taskId))
  } catch {
    // Storage blocked or full: kept for this page, and on the server.
  }
}

const entryOf = (taskId: string): Entry | null => {
  const known = entries.get(taskId)
  if (known) return known
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(taskId)) ?? 'null') as { layout?: unknown; base?: unknown } | null
    const layout = cleanLayout(saved?.layout)
    if (!layout) return null
    const entry = { layout, base: Number(saved?.base) || 0, unsent: true }
    entries.set(taskId, entry)
    return entry
  } catch {
    return null
  }
}

export interface OpenedLayout {
  layout: TaskLayout | null
  savedAt: number
  /** It isn't what this browser had: another device left it, or this one hadn't opened the task yet. */
  elsewhere: boolean
}

/** How a task's page should open: as this browser left it, unless another device has changed it since. */
export const layoutFor = (taskId: string, server: ServerLayout | null | undefined): OpenedLayout => {
  const entry = entryOf(taskId)
  const savedAt = server?.savedAt ?? 0
  if (entry && entry.base >= savedAt) {
    if (entry.unsent) schedule(taskId)
    return { layout: entry.layout, savedAt: entry.base, elsewhere: false }
  }
  const layout = cleanLayout(server?.state)
  if (layout) store(taskId, { layout, base: savedAt, unsent: false })
  // The same as here: our own save, heard of before its answer came.
  return { layout, savedAt, elsewhere: !entry || JSON.stringify(entry.layout) !== JSON.stringify(layout) }
}

/** Changes settle this long before they're sent. */
const SETTLE_MS = 1_000
/** At most one save this often: a page that keeps changing its title mustn't use up the API's rate limit. */
const EVERY_MS = 15_000
const MAX_FAILURES = 5

interface Sender {
  timer?: ReturnType<typeof setTimeout>
  sending: boolean
  sentAt: number
  failures: number
}
const senders = new Map<string, Sender>()
const senderOf = (taskId: string) => {
  let sender = senders.get(taskId)
  if (!sender) senders.set(taskId, (sender = { sending: false, sentAt: 0, failures: 0 }))
  return sender
}

const schedule = (taskId: string, wait = SETTLE_MS) => {
  const sender = senderOf(taskId)
  clearTimeout(sender.timer)
  sender.timer = setTimeout(() => void send(taskId), Math.max(wait, sender.sentAt + EVERY_MS - Date.now()))
}

const send = async (taskId: string) => {
  const sender = senderOf(taskId)
  clearTimeout(sender.timer)
  const entry = entries.get(taskId)
  // One at a time, so an older save can't land after a newer one.
  if (!entry?.unsent || sender.sending) return
  sender.sending = true
  sender.sentAt = Date.now()
  try {
    const { savedAt } = (await api.put(`/tasks/${taskId}/layout`, entry.layout)).data.data as { savedAt: number }
    sender.failures = 0
    const now = entries.get(taskId)
    if (now) store(taskId, { layout: now.layout, base: savedAt, unsent: now.layout !== entry.layout })
  } catch {
    // Offline, or a task the server is still making: tried again, a few times, then with the next change.
    sender.failures++
  } finally {
    sender.sending = false
  }
  if (entries.get(taskId)?.unsent && sender.failures < MAX_FAILURES) schedule(taskId)
}

/** Keeps the page's layout: here at once, on the server a moment later. */
export const saveLayout = (taskId: string, layout: TaskLayout) => {
  const clean = cleanLayout(layout)!
  store(taskId, { layout: clean, base: entryOf(taskId)?.base ?? 0, unsent: true })
  senderOf(taskId).failures = 0
  schedule(taskId)
}

/** Sends what's waiting now: the page is being left. */
export const flushLayout = (taskId: string) => void send(taskId)

/** The task is gone. */
export const forgetLayout = (taskId: string) => {
  clearTimeout(senders.get(taskId)?.timer)
  senders.delete(taskId)
  entries.delete(taskId)
  try {
    localStorage.removeItem(storageKey(taskId))
  } catch {
    // Nothing to clear.
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') for (const taskId of entries.keys()) flushLayout(taskId)
  })
}
