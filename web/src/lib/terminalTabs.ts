import { useSyncExternalStore } from 'react'
import { getAuthToken } from '@/lib/authToken'
import { cleanLayout, type SavedTerminals } from '@/lib/taskLayout'

/*
 * A task's terminals, each a tab in the right panel. A shell keeps running on
 * the server when the panel is shut, the task is switched or the page
 * refreshed: the tabs are saved with the task, and reattach to their shells.
 * Only closing a tab (or the shell exiting) ends one.
 */

/** Most terminals in one task. (The server allows ten running ones per user, across tasks.) */
export const MAX_TERMINALS = 5

/** With new tabs on these shells, numbered with the lowest numbers not in use. */
const withShells = (terminals: SavedTerminals | null, sids: string[]): SavedTerminals['tabs'] => {
  const tabs = [...(terminals?.tabs ?? [])]
  for (const sid of sids.slice(0, MAX_TERMINALS - tabs.length)) {
    let number = 1
    while (tabs.some((tab) => tab.number === number)) number++
    tabs.push({ id: Math.max(0, ...tabs.map((tab) => tab.id)) + 1, number, sid })
  }
  return tabs
}

/** With one more, showing. The same if there are as many as there can be. */
export const addTerminal = (terminals: SavedTerminals | null): SavedTerminals => {
  if (terminals && terminals.tabs.length >= MAX_TERMINALS) return terminals
  const tabs = withShells(terminals, [crypto.randomUUID()])
  return { tabs, activeId: tabs.at(-1)!.id }
}

/** With a tab for each running shell that has none (a start script's, one opened on another device). */
export const adoptShells = (terminals: SavedTerminals, sids: string[]): SavedTerminals => {
  const missing = sids.filter((sid) => !killed.has(sid) && !terminals.tabs.some((tab) => tab.sid === sid))
  return missing.length && terminals.tabs.length < MAX_TERMINALS ? { ...terminals, tabs: withShells(terminals, missing) } : terminals
}

/** Without that one; if it was showing, its neighbor does. Null once none is left. */
export const withoutTerminal = (terminals: SavedTerminals, id: number): SavedTerminals | null => {
  const index = terminals.tabs.findIndex((tab) => tab.id === id)
  const tabs = terminals.tabs.filter((tab) => tab.id !== id)
  if (!tabs.length) return null
  return { tabs, activeId: terminals.activeId === id ? tabs[Math.min(index, tabs.length - 1)]!.id : terminals.activeId }
}

/** The first time a task's terminal opens: its tabs from before they were saved with the task, or a new one. */
export const firstTerminals = (taskId: string): SavedTerminals => {
  const key = `terminal-tabs:${taskId}`
  try {
    const old = cleanLayout({ terminals: JSON.parse(localStorage.getItem(key) ?? 'null') as unknown })?.terminals
    localStorage.removeItem(key)
    if (old) return { tabs: old.tabs.slice(0, MAX_TERMINALS), activeId: old.activeId }
  } catch {
    // Nothing kept.
  }
  return addTerminal(null)
}

/** Shells whose tab was closed on purpose: one still on its way out doesn't get a tab again. */
export const killed = new Set<string>()

/** The terminals connected from here, by shell (lib/terminalPool, which loads with the first one). `end` is false when it couldn't say so. */
export const sessions = new Map<string, { end(): boolean }>()

/** ws(s)://…/api/tasks/:id/terminal, from the same base the REST client uses. */
export const terminalUrl = (taskId: string) => {
  const base = import.meta.env.VITE_API_URL || '/api'
  const absolute = base.startsWith('http') ? base : `${location.origin}${base}`
  return `${absolute.replace(/^http/, 'ws').replace(/\/$/, '')}/tasks/${taskId}/terminal`
}

/** Ends a shell, whose tab was closed. `running`: its task has a sandbox it may be in. */
export const endShell = (taskId: string, sid: string, running: boolean) => {
  killed.add(sid)
  if (!sessions.get(sid)?.end() && running) endUnattached(taskId, sid)
}

/** …that isn't connected from here. */
const endUnattached = (taskId: string, sid: string) => {
  const socket = new WebSocket(terminalUrl(taskId))
  const timer = setTimeout(() => socket.close(), 15_000)
  socket.onopen = async () => {
    const token = await getAuthToken()
    // Not worth waking a sandbox that's asleep.
    socket.send(JSON.stringify({ type: 'auth', token: token ?? '', terminal: sid, cols: 80, rows: 24, wake: false }))
  }
  socket.onmessage = (event) => {
    if (typeof event.data !== 'string' || (JSON.parse(event.data) as { type?: string }).type !== 'ready') return
    socket.send(JSON.stringify({ type: 'close' }))
    socket.close()
  }
  socket.onclose = () => clearTimeout(timer)
}

/*
 * What each shell says it's doing (the folder, the running command, an app's
 * own title), like a real terminal's tab. Kept apart from the page's state:
 * some change it many times a second, and only its tab redraws.
 */
const titles = new Map<string, string>()
const listeners = new Set<() => void>()
export const setTerminalTitle = (sid: string, title: string) => {
  if ((titles.get(sid) ?? '') === title) return
  titles.set(sid, title)
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const useTerminalTitle = (sid: string) => useSyncExternalStore(subscribe, () => titles.get(sid))
