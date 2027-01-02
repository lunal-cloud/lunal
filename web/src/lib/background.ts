import { useSyncExternalStore } from 'react'
import { storage } from './storage'

/*
 * The new task page's background: the field of dots (the default), Christmas
 * or plain, and the dots' color. Kept in this browser, like the theme, and shared live
 * so a change in Settings shows everywhere at once.
 */

/** Dots, snow with Santa, nothing, or your own picture (stored on the server, see useBackgroundImage). */
export type BackgroundStyle = 'dots' | 'christmas' | 'plain' | 'image'

const STYLES: readonly string[] = ['dots', 'christmas', 'plain', 'image'] satisfies BackgroundStyle[]

export interface Background {
  style: BackgroundStyle
  /** The dots' color, as hex. */
  color: string
}

export const DOT_COLORS = [
  { value: '#E14B7D', label: 'Raspberry' },
  { value: '#0095FF', label: 'Blue' },
  { value: '#8B7CFF', label: 'Violet' },
  { value: '#3CCB7F', label: 'Green' },
  { value: '#FFB547', label: 'Amber' },
  { value: '#A1A1AA', label: 'Gray' },
]

/** For anyone who hasn't picked one. */
export const DEFAULT_BACKGROUND: Background = { style: 'dots', color: DOT_COLORS[0]!.value }

/**
 * Christmas 2026 was everyone's background for the season. It's over: whoever
 * still has it saved from then is back on the default. Picked since (saved
 * with this id), it stays.
 */
const SEASON = 'after-christmas-2026'

type Saved = Partial<Background> & { season?: string }

const KEY = 'lunal.background'
const listeners = new Set<() => void>()
let current: Background | null = null

export const getBackground = (): Background => {
  if (current) return current
  try {
    const saved = JSON.parse(storage.get(KEY) ?? 'null') as Saved | null
    const leftover = saved?.style === 'christmas' && saved.season !== SEASON
    current = {
      style: saved?.style && STYLES.includes(saved.style) && !leftover ? saved.style : DEFAULT_BACKGROUND.style,
      color: typeof saved?.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color) ? saved.color : DEFAULT_BACKGROUND.color,
    }
  } catch {
    current = DEFAULT_BACKGROUND
  }
  return current
}

export const setBackground = (change: Partial<Background>) => {
  current = { ...getBackground(), ...change }
  storage.set(KEY, JSON.stringify({ ...current, season: SEASON } satisfies Saved))
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useBackground = () => useSyncExternalStore(subscribe, getBackground)
