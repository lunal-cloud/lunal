import { useQueryClient } from '@tanstack/react-query'
import { useTheme } from 'next-themes'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { BILLING_KEY } from '@/hooks/useBilling'
import { GITHUB_KEYS } from '@/hooks/useGithub'
import { SLACK_STATUS_KEY } from '@/hooks/useSlack'
import type { Desktop } from '@/lib/desktop'

/** Keeps the desktop app's window and the web app in step. */
export function DesktopSync({ desktop }: { desktop: Desktop }) {
  const { theme } = useTheme()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  useEffect(() => {
    const send = () => {
      const { backgroundColor } = getComputedStyle(document.body)
      desktop.setAppearance({ theme: theme === 'light' || theme === 'dark' ? theme : 'system', background: backgroundColor })
    }
    send()
    // The mode is a class on <html>; a color theme's colors are a style tag in <head>.
    const observer = new MutationObserver(send)
    observer.observe(document.documentElement, { attributeFilter: ['class', 'style'] })
    observer.observe(document.head, { childList: true, characterData: true, subtree: true })
    return () => observer.disconnect()
  }, [desktop, theme])

  useEffect(() => desktop.onOpen((path) => void navigate(path)), [desktop, navigate])

  // GitHub, Slack and checkout finish in the browser, so what they changed is read again.
  useEffect(
    () =>
      desktop.onReturned(() => {
        for (const queryKey of [...GITHUB_KEYS, SLACK_STATUS_KEY, BILLING_KEY]) void queryClient.invalidateQueries({ queryKey })
      }),
    [desktop, queryClient],
  )

  return null
}
