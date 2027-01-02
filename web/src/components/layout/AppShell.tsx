import FileSync from '@/components/shared/FileSync'
import { desktop } from '@/lib/desktop'
import { AnimatePresence, motion } from 'framer-motion'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Outlet, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import { IconMenu, IconPanelLeftClose, IconPanelLeftOpen } from '@/icons'
import AnnouncementCard from '@/components/layout/AnnouncementCard'
import StudentDialog from '@/components/billing/StudentDialog'
import TiunLicenseSync from '@/components/billing/TiunLicenseSync'
import Sidebar from '@/components/layout/Sidebar'
import CommandPaletteHost, { openCommandPalette, openThreadSearch } from '@/components/layout/CommandPalette'
import SettingsSidebar from '@/components/settings/SettingsSidebar'
import { IconButton } from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import QuickInputHost from '@/components/tasks/QuickInput'
import SidebarResizer from '@/components/tasks/SidebarResizer'
import { useAgentSounds } from '@/hooks/useAgentSounds'
import { useSettings } from '@/hooks/useSettings'
import { useCommands } from '@/lib/shortcuts/dispatcher'
import { setKeybindingOverrides, useShortcutHint } from '@/lib/shortcuts/store'
import { MAIN_SIDEBAR } from '@/lib/sidebarWidth'

const COLLAPSED_KEY = 'sidebar-collapsed'
/** As dragged, but never so wide that a narrower window's page has no room. */
const SIDEBAR_WIDTH_CLASS = 'w-[min(var(--sidebar-width),40vw)]'

/** What the shell gives its pages. */
export interface ShellContext {
  sidebarCollapsed: boolean
  /** Opens the sidebar's drawer (phones). */
  openMenu: () => void
}

/** A bigger icon than a button's usual 17px: it stands alone at the top. */
const MENU_ICON_CLASS = '[--icon:23px]'

/**
 * Phones: the button that opens the sidebar's drawer. The shell shows it in a bar
 * of its own above most pages; a page with a header of its own (a task) puts it there.
 */
export function MenuButton({ className }: { className?: string }) {
  const { openMenu } = useOutletContext<ShellContext>()
  return (
    <IconButton label="Open menu" size="md" onClick={openMenu} className={cx(MENU_ICON_CLASS, 'shrink-0 md:hidden', className)}>
      <IconMenu />
    </IconButton>
  )
}

const readCollapsed = () => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

/** Sidebar + page. Desktop: collapsible column. Mobile: slide-over drawer. */
export default function AppShell() {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [sidebarWidth, setSidebarWidth] = useState(MAIN_SIDEBAR.read)
  const [resizing, setResizing] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const openMenu = useCallback(() => setDrawerOpen(true), [])
  const location = useLocation()
  // In settings, the sidebar is settings' own; its back arrow returns to where you came from.
  const inSettings = location.pathname.startsWith('/settings')
  // A task's header holds the menu button on phones, so the shell's bar would only waste a row.
  // The new task page's background (and onboarding's, the same page behind it) fills the screen, so the button floats over it.
  const floatingMenuButton = /^\/(tasks\/new|onboarding)$/.test(location.pathname)
  const ownMenuButton = /^\/tasks\/(?!new$)[^/]+$/.test(location.pathname)

  // Whether the page scrolls further up or down: the fades show where it does.
  const mainRef = useRef<HTMLElement>(null)
  const [edges, setEdges] = useState({ top: false, bottom: false })
  const measureEdges = () => {
    const main = mainRef.current
    if (!main) return
    const top = main.scrollTop > 1
    const bottom = main.scrollTop + main.clientHeight < main.scrollHeight - 1
    setEdges((now) => (now.top === top && now.bottom === bottom ? now : { top, bottom }))
  }
  // Again when the page or the window changes size (a new page, a list that grew).
  useEffect(() => {
    const main = mainRef.current
    if (!main) return
    measureEdges()
    const observer = new ResizeObserver(measureEdges)
    observer.observe(main)
    for (const child of Array.from(main.children)) observer.observe(child)
    const mutations = new MutationObserver(() => {
      for (const child of Array.from(main.children)) observer.observe(child)
      measureEdges()
    })
    mutations.observe(main, { childList: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [location.pathname])
  const [backTo, setBackTo] = useState('/tasks/new')
  if (!inSettings && backTo !== location.pathname + location.search) setBackTo(location.pathname + location.search)

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
    } catch {
      // Storage blocked: the choice just doesn't persist.
    }
  }, [collapsed])

  // Close the drawer on navigation (back/forward included).
  const [lastPath, setLastPath] = useState(location.pathname)
  if (lastPath !== location.pathname) {
    setLastPath(location.pathname)
    setDrawerOpen(false)
  }

  // The user's own keyboard shortcuts, from their settings.
  const settings = useSettings()
  const keybindings = settings.data?.keybindings
  useEffect(() => {
    if (keybindings) setKeybindingOverrides(keybindings)
  }, [keybindings])

  useAgentSounds()

  const navigate = useNavigate()
  const sidebarHint = useShortcutHint('sidebar.toggle')
  useCommands({
    'commandPalette.open': () => openCommandPalette(),
    'shortcuts.open': () => void navigate('/settings/keyboard'),
    'settings.open': () => void navigate('/settings'),
    'task.new': () => void navigate('/tasks/new'),
    // The message box showing on this page (the new task page's, or the open chat's).
    'chat.focusComposer': () => {
      const box = [...document.querySelectorAll<HTMLTextAreaElement>('[data-composer] textarea')].find(
        (el) => el.offsetParent && !el.disabled,
      )
      if (!box) return false
      box.focus()
      box.setSelectionRange(box.value.length, box.value.length)
    },
    'sidebar.toggle': () => {
      if (window.matchMedia('(min-width: 768px)').matches) setCollapsed((value) => !value)
      else setDrawerOpen((value) => !value)
    },
    'threads.search': () => openThreadSearch(),
  })

  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setDrawerOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen])

  return (
    // Desktop: the sidebar sits on the window's background and the page is an
    // inset, rounded panel beside it. Phones: the page fills the screen.
    <div className="flex h-dvh overflow-hidden bg-background md:bg-sidebar">
      {/* Slides shut: the column narrows while the sidebar keeps its width, clipped. */}
      <div
        className="relative hidden shrink-0 md:block"
        style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}
        data-sidebar-width
      >
        <aside
          className={cx(
            'h-full overflow-hidden select-none',
            // Only opening and closing slide; a drag follows at once.
            resizing ? 'transition-none' : 'transition-[width,opacity] duration-300 ease-soft motion-reduce:transition-none',
            collapsed ? 'w-0 opacity-0' : SIDEBAR_WIDTH_CLASS,
          )}
          inert={collapsed}
          aria-hidden={collapsed || undefined}
        >
          <div className={cx('h-full', SIDEBAR_WIDTH_CLASS)}>
            {inSettings ? (
              <SettingsSidebar backTo={backTo} onCollapse={() => setCollapsed(true)} />
            ) : (
              <Sidebar onCollapse={() => setCollapsed(true)} />
            )}
          </div>
        </aside>
        {!collapsed && (
          <SidebarResizer edge="right" limits={MAIN_SIDEBAR} width={sidebarWidth} onResize={setSidebarWidth} onDragChange={setResizing} />
        )}
      </div>

      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              className="fixed inset-0 z-40 bg-[var(--scrim)] md:hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDrawerOpen(false)}
            />
            {/* Swiped left (or flicked), it shuts; the list still scrolls up and down. */}
            <motion.aside
              className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] bg-sidebar shadow-popover select-none md:hidden"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
              drag="x"
              dragDirectionLock
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={{ left: 0.8, right: 0 }}
              dragMomentum={false}
              onDragEnd={(_event, info) => {
                if (info.offset.x < -72 || info.velocity.x < -400) setDrawerOpen(false)
              }}
            >
              {inSettings ? <SettingsSidebar backTo={backTo} /> : <Sidebar />}
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <div
        className={cx(
          'flex min-w-0 flex-1 flex-col transition-[padding] duration-300 ease-soft motion-reduce:transition-none md:py-2 md:pr-2',
          collapsed && 'md:pl-2',
        )}
      >
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background md:rounded-xl md:shadow-card">
          {!ownMenuButton && (
            <div
              data-titlebar
              className={cx(
                'flex h-12 shrink-0 items-center px-2 window-buttons:pl-[var(--window-buttons)] md:hidden',
                floatingMenuButton && 'absolute top-0 left-0 z-30',
              )}
            >
              <IconButton label="Open menu" size="md" onClick={openMenu} className={MENU_ICON_CLASS}>
                <IconMenu />
              </IconButton>
            </div>
          )}
          {collapsed && (
            <IconButton
              label="Show sidebar"
              shortcut={sidebarHint}
              onClick={() => setCollapsed(false)}
              className="absolute top-2 left-2 z-30 hidden md:inline-flex window-buttons:hidden"
            >
              <IconPanelLeftOpen />
            </IconButton>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col">
            <main ref={mainRef} onScroll={measureEdges} className={cx('min-h-0 flex-1 overflow-y-auto', inSettings && 'roomy')}>
              <Outlet context={{ sidebarCollapsed: collapsed, openMenu } satisfies ShellContext} />
            </main>
            {/* Every page fades at an edge while there's more to scroll that way (none shows on a page that doesn't scroll). */}
            <div
              aria-hidden
              className={cx(
                'pointer-events-none absolute inset-x-0 top-0 h-12 bg-linear-to-b from-background to-transparent transition-opacity duration-200',
                edges.top ? 'opacity-100' : 'opacity-0',
              )}
            />
            <div
              aria-hidden
              className={cx(
                'pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-background to-transparent transition-opacity duration-200',
                edges.bottom ? 'opacity-100' : 'opacity-0',
              )}
            />
          </div>
        </div>
      </div>
      {/* The desktop app: one button beside the window's own, in the same place open or shut. After the
          page, so no title bar row under it takes its clicks. */}
      <div data-titlebar-cover className="fixed top-4 left-[var(--window-buttons)] z-30 hidden md:window-buttons:block">
        <IconButton
          label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
          shortcut={sidebarHint}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <IconPanelLeftOpen /> : <IconPanelLeftClose />}
        </IconButton>
      </div>
      <AnnouncementCard />
      <StudentDialog />
      <TiunLicenseSync />
      <QuickInputHost />
      {desktop && <FileSync desktop={desktop} />}
      <CommandPaletteHost onOpen={closeDrawer} />
    </div>
  )
}
