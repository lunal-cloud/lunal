import { useSyncExternalStore } from 'react'

/*
 * Whether agents make a sound (Settings → General). On unless turned off, and
 * kept in this browser. Read from storage each time: the tab that rings may
 * not be the one it was turned off in.
 */

const KEY = 'lunal.agent-sounds'
const listeners = new Set<() => void>()
/** The choice while storage is blocked: lasts until a reload. */
let unsaved: boolean | null = null

export const agentSoundsOn = () => {
  if (unsaved !== null) return unsaved
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

export const setAgentSounds = (on: boolean) => {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
    unsaved = null
  } catch {
    unsaved = on
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  // Changed in another tab.
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

export const useAgentSoundsOn = () => useSyncExternalStore(subscribe, agentSoundsOn)
