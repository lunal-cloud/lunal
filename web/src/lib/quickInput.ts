import { useSyncExternalStore, type ReactNode } from 'react'

/*
 * Quick input: a box at the top of the screen that asks for a name
 * or picks from a list. `quickInput` opens it and resolves with the choice,
 * or null when dismissed. <QuickInputHost/> draws it.
 */

export interface QuickItem {
  label: string
  description?: string
  value: string
  icon?: ReactNode
  /** A heading shown above the first item of each run with the same section ("Commands", "Tasks"). Typed text matches it too. */
  section?: string
  /** Shown at the row's end: its keyboard shortcut. */
  hint?: string
}

export interface QuickAsk {
  placeholder: string
  /** A list to pick from, filtered by what's typed. */
  items?: QuickItem[]
  /** Starting text. */
  value?: string
  /** Match as Go to File does: letters in order, best first. */
  fuzzy?: boolean
  /** Typed text is an answer too (an input box, or a list that also takes a new name). */
  free?: boolean
  /** Enter with nothing typed is an answer too (an optional message), not just dismissal. */
  optional?: boolean
  /** Shown first before anything is typed; the rest of the list follows. */
  suggested?: QuickItem[]
  /** Most matches shown once something is typed. */
  limit?: number
  /** Nearer the middle of the screen (the command palette), not under the top bar. */
  centered?: boolean
}

type Open = QuickAsk & { resolve: (answer: string | null) => void }

let current: Open | null = null
const listeners = new Set<() => void>()
const set = (next: Open | null) => {
  current = next
  for (const listener of listeners) listener()
}

export const quickInput = (ask: QuickAsk) =>
  new Promise<string | null>((resolve) => {
    current?.resolve(null)
    set({ ...ask, resolve })
  })

export const answerQuickInput = (answer: string | null) => {
  const open = current
  set(null)
  open?.resolve(answer)
}

export const useQuickInput = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )

/** How well `query` matches `text` as letters in order (-1: not at all). Runs and word starts count more. */
export const fuzzyScore = (query: string, text: string) => {
  let score = 0
  let from = 0
  let last = -2
  for (const char of query) {
    const index = text.indexOf(char, from)
    if (index < 0) return -1
    score += index === last + 1 ? 3 : 1
    if (index === 0 || '/._- '.includes(text[index - 1]!)) score += 2
    last = index
    from = index + 1
  }
  return score - text.length / 100
}
