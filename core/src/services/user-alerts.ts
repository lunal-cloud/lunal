/*
 * What the web app makes a sound for, across all of a person's threads: an
 * agent finished, or it needs something from them. In memory, like the runs
 * themselves: with no page open there's nobody to tell.
 */

export interface UserAlert {
  /** `done`: finished, or couldn't. `input`: waiting on an answer or a permission. */
  kind: 'done' | 'input'
  taskId: string
  chatId: string
}

type Listener = (alert: UserAlert) => void

const listeners = new Map<string, Set<Listener>>()

export const alertUser = (userId: string, alert: UserAlert) => {
  for (const listener of listeners.get(userId) ?? []) listener(alert)
}

/** Gives back how to stop. */
export const watchAlerts = (userId: string, listener: Listener) => {
  let mine = listeners.get(userId)
  if (!mine) listeners.set(userId, (mine = new Set()))
  mine.add(listener)
  return () => {
    mine.delete(listener)
    if (!mine.size && listeners.get(userId) === mine) listeners.delete(userId)
  }
}

/** A request settled sooner than this (by the agent, or replayed after a restart) needed nobody. */
const SETTLE_MS = 300
/** The next of several questions comes right after an answer: whoever gave it is still there. */
const ANSWERED_MS = 1000

/** Watches one run's requests, and says `input` when it's left waiting on the user. Once for requests that come together. */
export const inputAlerts = (isWaiting: () => boolean, tell: () => void) => {
  let timer: ReturnType<typeof setTimeout> | null = null
  let answeredAt = -Infinity
  return {
    opened: () => {
      if (timer || Date.now() - answeredAt < ANSWERED_MS) return
      timer = setTimeout(() => {
        timer = null
        if (isWaiting()) tell()
      }, SETTLE_MS)
      timer.unref()
    },
    answered: () => {
      answeredAt = Date.now()
    },
  }
}
