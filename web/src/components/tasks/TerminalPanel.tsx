import { useTheme } from 'next-themes'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { useOpenInBrowser } from '@/components/tasks/openInBrowser'
import TerminalFind from '@/components/tasks/TerminalFind'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import api from '@/lib/api'
import type { SavedTerminals } from '@/lib/taskLayout'
import { paintTerminals, terminalView, THEMES } from '@/lib/terminalPool'

/** A drop shorter than this goes unsaid: what's typed meanwhile gets there all the same. */
const SAY_AFTER_MS = 1500

/**
 * The task's terminals, one showing at a time. Their tabs are the right
 * panel's (PanelBar). The terminals themselves are kept apart from the page
 * (lib/terminalPool): this only puts the one that's open on screen.
 */
export default function TerminalPanel({
  taskId,
  visible,
  terminals,
  onAdopt,
  quiet,
}: {
  taskId: string
  visible: boolean
  terminals: SavedTerminals
  /** The shells running in the sandbox: those without a tab get one. */
  onAdopt: (sids: string[]) => void
  /** Opened with the page, not by a click: leaves the keyboard where it is. */
  quiet: boolean
}) {
  const { resolvedTheme } = useTheme()
  const theme = resolvedTheme === 'light' ? 'light' : 'dark'
  useLayoutEffect(() => paintTerminals(theme), [theme])

  /** Until someone clicks in the panel or opens it again, terminals that came with the page don't take the keyboard. */
  const quietRef = useRef(quiet)
  // Before the terminals' own effects, which read it.
  useLayoutEffect(() => {
    if (!visible || !quiet) quietRef.current = false
  }, [visible, quiet])

  const onAdoptRef = useRef(onAdopt)
  useEffect(() => {
    onAdoptRef.current = onAdopt
  })
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    void api
      .get(`/tasks/${taskId}/terminals`)
      .then(({ data }) => {
        if (!cancelled) onAdoptRef.current((data.data as { id: string }[]).map((shell) => shell.id))
      })
      .catch(() => {
        // No sandbox running: nothing to add.
      })
    return () => {
      cancelled = true
    }
  }, [taskId, visible])

  return (
    <div
      className="relative h-full"
      style={{ background: THEMES[theme].background }}
      onPointerDownCapture={() => (quietRef.current = false)}
    >
      {terminals.tabs.map((tab) => (
        <TerminalTab
          key={tab.sid}
          taskId={taskId}
          sid={tab.sid}
          showing={tab.id === terminals.activeId}
          visible={visible}
          quietRef={quietRef}
        />
      ))}
    </div>
  )
}

/** One terminal: where it's put while it's open. */
function TerminalTab({
  taskId,
  sid,
  showing,
  visible,
  quietRef,
}: {
  taskId: string
  sid: string
  /** The tab that's open. */
  showing: boolean
  /** The panel is on screen. */
  visible: boolean
  /** True while it mustn't take the keyboard. */
  quietRef: RefObject<boolean>
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [view] = useState(() => terminalView(taskId, sid))
  const { link, drawn, finding, found } = useSyncExternalStore(view.subscribe, view.snapshot)
  const active = showing && visible

  useEffect(() => view.hold(), [view])

  const openInBrowser = useOpenInBrowser()
  useEffect(() => view.openLocalWith(openInBrowser), [view, openInBrowser])

  // Before the screen is painted, so it's there with its tab.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!active || !container) return
    view.show(container)
    if (!quietRef.current) view.focus()
    return () => view.hide()
  }, [view, active, quietRef])

  const connecting = link === 'connecting' || (link === 'asleep' && !drawn)
  const late = useLate(connecting && drawn)
  return (
    <div className={showing ? 'absolute inset-0' : 'hidden'}>
      <div ref={containerRef} className="absolute inset-0" />
      {finding && <TerminalFind view={view} found={found} />}
      {link === 'elsewhere' && (
        <div
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center"
          role="status"
        >
          <p className="text-[13px] text-fg-muted">This terminal is open in another window</p>
          <Button size="sm" onClick={() => view.link.takeBack()}>
            Use it here
          </Button>
        </div>
      )}
      {connecting && (!drawn || late) && (
        <div
          className={`pointer-events-none absolute ${drawn ? `${finding ? 'top-12' : 'top-2'} right-3 z-10` : 'inset-0 flex items-center justify-center'}`}
          role="status"
          aria-label="Connecting to the sandbox"
        >
          <Spinner className="text-fg-subtle" />
        </div>
      )}
    </div>
  )
}

/** Whether `on` has been for a while. */
const useLate = (on: boolean) => {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!on) return
    const timer = setTimeout(() => setLate(true), SAY_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [on])
  return on && late
}
