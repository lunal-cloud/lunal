import { useEffect } from 'react'
import { listenForAlerts } from '@/lib/agentAlerts'
import { agentSoundsOn } from '@/lib/agentSounds'
import { ting, unlockTing } from '@/lib/ting'

const GESTURES = ['pointerup', 'keydown'] as const

/**
 * A ting when an agent is done, a double ting when one needs the user, in any
 * thread. With several tabs open only one listens (the lock's holder), so it
 * rings once; when that tab closes, another takes over. A tab joins in once
 * it was clicked or typed in: before that the browser wouldn't let it ring.
 */
export const useAgentSounds = () => {
  useEffect(() => {
    const stop = new AbortController()
    const { signal } = stop
    const start = () => {
      // Escape and the like don't count as using the page.
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return
      for (const type of GESTURES) window.removeEventListener(type, start, true)
      void unlockTing().catch(() => {})
      const listen = () =>
        listenForAlerts(({ kind }) => {
          if (agentSoundsOn()) void ting(kind === 'input' ? 2 : 1).catch(() => {})
        }, signal)
      // No locks on a plain http address (some self-hosted apps): every tab rings.
      if (navigator.locks) navigator.locks.request('lunal.agent-sounds', { signal }, listen).catch(() => {})
      else void listen()
    }
    for (const type of GESTURES) window.addEventListener(type, start, { capture: true, signal })
    // Already used: signed in on this page, say.
    if (navigator.userActivation?.hasBeenActive) start()
    return () => stop.abort()
  }, [])
}
