import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { IconCheck } from '@/icons'
import { matches, TOUCH } from '@/lib/media'
import { cx } from './cx'

const EASE = [0.22, 1, 0.36, 1] as const

interface MenuContext {
  close: () => void
  highlightId: string
  hovered: string | null
  setHovered: (key: string | null) => void
  /** Compact rows, like a code editor's menus. */
  dense: boolean
  /** Rows the size of small tabs. */
  small?: boolean
}
const Ctx = createContext<MenuContext | null>(null)

export interface MenuTriggerProps {
  onClick: (event: ReactMouseEvent<HTMLElement>) => void
  'aria-expanded': boolean
  'aria-haspopup': 'menu'
  'aria-controls': string
}

/** `x` is from the window's left (start) or right (end); `otherX` is the same for the other align. */
type Position = { side: 'top' | 'bottom'; y: number; align: 'start' | 'end'; x: number; otherX: number }

/** Roughly how tall a menu gets; below this much room it opens upward. */
const FLIP_ROOM = 220
/** The least room kept between a menu and the window's edges. */
const EDGE = 8

/**
 * Calls `onChange` when the window gets narrower or wider, not when only its
 * height changes: a phone's keyboard opening (to type in a menu's search) does that.
 */
const onWidthChange = (onChange: () => void) => {
  let width = window.innerWidth
  const listener = () => {
    if (window.innerWidth === width) return
    width = window.innerWidth
    onChange()
  }
  window.addEventListener('resize', listener)
  return () => window.removeEventListener('resize', listener)
}

/**
 * A dropdown: a white panel that scales in from the trigger's corner, with
 * one highlight that glides between rows. It renders over the page (a portal),
 * so scrolling lists never clip it, and opens upward when there's no room below,
 * or to the trigger's other side when there's none on its own.
 */
export default function Menu({
  trigger,
  align = 'end',
  side = 'bottom',
  width = 'w-52',
  className,
  dense = false,
  small = false,
  onOpenChange,
  children,
}: {
  trigger: (props: MenuTriggerProps) => ReactNode
  align?: 'start' | 'end'
  /** Opens above the trigger (for menus at the bottom of the screen). */
  side?: 'top' | 'bottom'
  width?: string
  className?: string
  /** Compact rows, like a code editor's menus. */
  dense?: boolean
  /** Rows the size of small tabs. */
  small?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}) {
  const [open, setOpenState] = useState(false)
  const [position, setPosition] = useState<Position>({ side, y: 0, align, x: 0, otherX: 0 })
  const [hovered, setHovered] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const reduceMotion = useReducedMotion()

  const setOpen = (next: boolean) => {
    setOpenState(next)
    setHovered(null)
    onOpenChange?.(next)
  }

  // Nothing in the page until it first opens: lists hold a closed one per row.
  const [used, setUsed] = useState(open)
  if (open && !used) setUsed(true)

  const close = (refocus = true) => {
    setOpen(false)
    if (refocus) rootRef.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus()
  }

  const toggle = (event: ReactMouseEvent<HTMLElement>) => {
    if (open) return setOpen(false)
    const rect = event.currentTarget.getBoundingClientRect()
    const below = window.innerHeight - rect.bottom
    const opensUp = side === 'top' ? rect.top > FLIP_ROOM || rect.top > below : below < FLIP_ROOM && rect.top > below
    const fromLeft = Math.max(EDGE, rect.left)
    const fromRight = Math.max(EDGE, window.innerWidth - rect.right)
    setPosition({
      side: opensUp ? 'top' : 'bottom',
      y: opensUp ? window.innerHeight - rect.top + 6 : rect.bottom + 6,
      align,
      x: align === 'end' ? fromRight : fromLeft,
      otherX: align === 'end' ? fromLeft : fromRight,
    })
    setOpen(true)
  }

  // Too wide to fit from the trigger to the window's far edge: it opens the other way, or with no room there
  // either (a phone), moves over instead of being squeezed.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    const room = Math.max(EDGE, window.innerWidth - EDGE - panel.offsetWidth)
    setPosition((now) => {
      if (now.x <= room) return now
      if (now.otherX <= room) return { ...now, align: now.align === 'end' ? 'start' : 'end', x: now.otherX, otherX: now.x }
      return { ...now, x: room }
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    // A search field (marked data-autofocus) takes focus first; otherwise the first row. Not on a
    // touch screen, where focusing the field would open the keyboard over the list.
    ;(
      (!matches(TOUCH) && panelRef.current?.querySelector<HTMLElement>('[data-autofocus]')) ||
      panelRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')
    )?.focus({ preventScroll: true })
    const shut = () => {
      setOpenState(false)
      setHovered(null)
      onOpenChange?.(false)
    }
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) shut()
    }
    // It's placed against the trigger: scrolling what holds the trigger closes it. Not other scrolls,
    // like a reply that keeps itself at the bottom while it's written.
    const onScroll = (event: Event) => (event.target as Node).contains(rootRef.current) && shut()
    document.addEventListener('mousedown', onDown)
    const offResize = onWidthChange(shut)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      offResize()
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, onOpenChange])

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
      return
    }
    const typing = (event.target as HTMLElement).tagName === 'INPUT'
    if (event.key.length === 1 && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const row = panelRef.current?.querySelector<HTMLElement>(`[data-letter="${CSS.escape(event.key.toUpperCase())}"]:not(:disabled)`)
      if (row) {
        // Handled here: the app's own shortcut on that letter doesn't run as well.
        event.preventDefault()
        row.click()
      }
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    // Home and End move the caret in a search field.
    if ((event.key === 'Home' || event.key === 'End') && typing) return
    event.preventDefault()
    const items = [...(panelRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  return (
    // Clicks stay inside the menu: a row it sits in shouldn't also react to them.
    <div ref={rootRef} className={className} onClick={(event) => event.stopPropagation()}>
      {trigger({
        onClick: toggle,
        'aria-expanded': open,
        'aria-haspopup': 'menu',
        'aria-controls': id,
      })}
      {used &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={panelRef}
                id={id}
                role="menu"
                onKeyDown={onKeyDown}
                onMouseLeave={() => setHovered(null)}
                onClick={(event) => event.stopPropagation()}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: position.side === 'top' ? 4 : -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.98, transition: { duration: 0.12 } }}
                transition={{ duration: 0.18, ease: EASE }}
                style={{
                  position: 'fixed',
                  [position.side === 'top' ? 'bottom' : 'top']: position.y,
                  [position.align === 'end' ? 'right' : 'left']: position.x,
                  transformOrigin: `${position.side} ${position.align === 'end' ? 'right' : 'left'}`,
                  // Never wider than the window (a phone). Not clipped: side lists (NestedMenu) sit outside it.
                  maxWidth: `calc(100vw - ${EDGE * 2}px)`,
                  // The height there is for it, for a long list inside to keep to.
                  ['--menu-room' as string]: `calc(100vh - ${position.y + EDGE}px)`,
                }}
                className={cx(
                  'z-50 bg-surface shadow-popover',
                  dense ? 'rounded-[6px] p-1' : small ? 'rounded-[9px] p-1' : 'rounded-[11px] p-[5px]',
                  width,
                )}
              >
                <Ctx.Provider value={{ close: () => close(), highlightId: `${id}-hl`, hovered, setHovered, dense, small }}>
                  {children}
                </Ctx.Provider>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  )
}

export function MenuItem({
  icon,
  onSelect,
  danger = false,
  disabled = false,
  hint,
  letter,
  keepOpen = false,
  checked,
  children,
}: {
  icon?: ReactNode
  onSelect: () => void
  /** Picks the row when typed while the menu is open, in capitals ("T"). */
  letter?: string
  danger?: boolean
  disabled?: boolean
  /** Doesn't close the menu (a row that opens a sub-list). */
  keepOpen?: boolean
  /** On or off, for rows you can pick several of: a check at the right when on. */
  checked?: boolean
  /** Muted text on the right (a shortcut, a count). */
  hint?: ReactNode
  children: ReactNode
}) {
  const ctx = useContext(Ctx)!
  const key = useId()
  const active = ctx.hovered === key && !disabled

  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      data-letter={letter}
      disabled={disabled}
      onMouseEnter={() => ctx.setHovered(key)}
      // Only keyboard focus lights a row: the first row takes focus when a click opens the menu, and shouldn't look pointed at.
      onFocus={(event) => event.currentTarget.matches(':focus-visible') && ctx.setHovered(key)}
      onClick={() => {
        if (!keepOpen) ctx.close()
        onSelect()
      }}
      className={cx(
        'relative flex w-full items-center text-left outline-none focus-visible:outline-none disabled:opacity-50',
        // Taller on touch screens, to hit with a finger.
        ctx.dense
          ? 'h-6 gap-2 rounded-[4px] px-2 text-[13px] touch:h-9'
          : ctx.small
            ? 'h-7 gap-1.5 rounded-[6px] px-2 text-[12.5px] font-medium touch:h-10'
            : 'h-8 gap-[9px] rounded-[6px] px-2.5 text-[13.5px] font-medium touch:h-10',
        danger ? 'text-danger' : 'text-text',
      )}
    >
      {active && (
        <motion.span
          layoutId={ctx.highlightId}
          className={cx('absolute inset-0', ctx.dense ? 'rounded-[4px]' : 'rounded-[6px]', danger ? 'bg-danger-soft' : 'bg-wash')}
          transition={{ type: 'spring', stiffness: 700, damping: 45, mass: 0.6 }}
        />
      )}
      {icon && (
        <span
          className={cx(
            'relative flex shrink-0',
            ctx.small ? '[&>svg]:size-3.5' : '[&>svg]:size-4',
            danger ? 'text-danger' : 'text-fg-subtle',
          )}
        >
          {icon}
        </span>
      )}
      {/* Clipped, not hidden: a hidden overflow is a scroll box, and the wheel would stop on it instead of scrolling the list. */}
      <span className="relative min-w-0 flex-1 overflow-clip text-ellipsis whitespace-nowrap">{children}</span>
      {checked && <IconCheck className="relative size-3.5 shrink-0 text-foreground" />}
      {hint && <span className={cx('relative shrink-0 text-fg-subtle', ctx.small ? 'text-[11px]' : 'text-[12px]')}>{hint}</span>}
    </button>
  )
}

export function MenuSeparator() {
  const dense = useContext(Ctx)?.dense
  return <div role="separator" className={cx('h-px bg-border', dense ? 'mx-1.5 my-1' : 'mx-2 my-[5px]')} />
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-2 pb-1 text-[12px] font-medium text-fg-subtle">{children}</div>
}

/**
 * A right-click menu: the same panel and rows as Menu, opened at the pointer
 * (kept on screen). `at` null means closed.
 */
export function ContextMenu({
  at,
  onClose,
  width = 'w-56',
  children,
}: {
  at: { x: number; y: number } | null
  onClose: () => void
  width?: string
  children: ReactNode
}) {
  const [hovered, setHovered] = useState<string | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!at) return
    const panel = panelRef.current
    if (panel) {
      // Flipped left or up when it would leave the screen.
      const { width: w, height: h } = panel.getBoundingClientRect()
      setPlace({
        left: at.x + w > window.innerWidth - 4 ? Math.max(4, at.x - w) : at.x,
        top: at.y + h > window.innerHeight - 4 ? Math.max(4, at.y - h) : at.y,
      })
      panel.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus()
    }
    const onDown = (event: MouseEvent) => !panelRef.current?.contains(event.target as Node) && onClose()
    // Only a scroll of what was clicked moves it away from the menu.
    const clicked = document.elementsFromPoint(at.x, at.y).find((element) => !panel?.contains(element)) ?? null
    const onScroll = (event: Event) => (event.target as Node).contains(clicked) && onClose()
    document.addEventListener('mousedown', onDown)
    const offResize = onWidthChange(onClose)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', onClose)
    return () => {
      setPlace(null)
      setHovered(null)
      document.removeEventListener('mousedown', onDown)
      offResize()
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', onClose)
    }
  }, [at, onClose])

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      return onClose()
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...(panelRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLElement)
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  if (!at) return null
  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      onKeyDown={onKeyDown}
      onMouseLeave={() => setHovered(null)}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        position: 'fixed',
        left: place?.left ?? at.x,
        top: place?.top ?? at.y,
        visibility: place ? 'visible' : 'hidden',
        maxWidth: 'calc(100vw - 8px)',
        maxHeight: 'calc(100dvh - 8px)',
      }}
      className={cx('z-50 overflow-y-auto overscroll-contain rounded-[6px] bg-surface p-1 shadow-popover', width)}
    >
      <Ctx.Provider value={{ close: onClose, highlightId: `${id}-hl`, hovered, setHovered, dense: true }}>{children}</Ctx.Provider>
    </div>,
    document.body,
  )
}
