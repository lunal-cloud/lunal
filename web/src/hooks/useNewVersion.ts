import { useEffect, useState } from 'react'
import { desktop } from '@/lib/desktop'

const EVERY_MS = 5 * 60_000

/**
 * The version of the app now live, once it differs from the one running here:
 * read from /version.json every few minutes and when the tab comes back. In the
 * desktop app, the version it has downloaded. Null until then, and always in dev.
 */
export const useNewVersion = () => {
  const [live, setLive] = useState<string | null>(null)

  useEffect(() => {
    if (desktop) return desktop.onUpdateReady(setLive)
    if (!import.meta.env.PROD) return
    let stopped = false
    const check = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const response = await fetch('/version.json', { cache: 'no-store' })
        if (!response.ok) return
        const { version, build } = (await response.json()) as { version?: string; build?: string }
        if (!stopped && build && build !== __APP_BUILD__) setLive(version ?? build)
      } catch {
        // Offline or mid-deploy: try again next time.
      }
    }
    const timer = window.setInterval(check, EVERY_MS)
    document.addEventListener('visibilitychange', check)
    void check()
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])

  return live
}
