import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useSelectedTabInView } from '@/hooks/useSelectedTabInView'
import { IconClose, IconGlobe } from '@/icons'
import { EntryIcon } from '@/components/tasks/fileBits'
import { cx } from '@/components/ui/cx'
import type { EditorTabs } from '@/hooks/useEditorTabs'
import { cutText } from '@/lib/cutText'
import { parseTarget } from '@/lib/gitStatus'

/*
 * Tabs styled like the chat tabs in the page header: the right panel's own
 * (PanelBar), the editor's open files among them.
 */

/** The widest a tab's name gets. */
const NAME_PX = 72
let canvas: CanvasRenderingContext2D | null = null

/** A tab's name, cut short with two dots (CSS only has the three-dot ellipsis). The whole one is the tab's tooltip. */
function TabName({ text, italic }: { text: string; italic?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(text)
  // Before paint, so the whole name never flashes.
  useLayoutEffect(() => {
    let gone = false
    const cut = () => {
      canvas ??= document.createElement('canvas').getContext('2d')
      if (gone || !ref.current || !canvas) return
      const style = getComputedStyle(ref.current)
      // Not `style.font`: it's empty when the app's font settings don't fit the shorthand.
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      canvas.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
      setShown(cutText(text, NAME_PX, (part) => canvas!.measureText(part).width))
    }
    cut()
    // Measured again in the app's font, if that was still loading.
    if (document.fonts.status === 'loading') void document.fonts.ready.then(cut)
    return () => {
      gone = true
    }
  }, [text, italic])
  return (
    <span ref={ref} className={cx(italic && 'italic')}>
      {shown}
    </span>
  )
}

/** One tab, styled like the chat tabs. */
export function HeaderTab({
  active,
  label,
  title,
  icon,
  italic,
  dirty,
  onSelect,
  onClose,
  extra,
  ...drag
}: {
  active: boolean
  label: string
  title: string
  icon: ReactNode
  italic?: boolean
  dirty?: boolean
  onSelect: () => void
  onClose: () => void
  extra?: ReactNode
  draggable?: boolean
  onDragStart?: (event: React.DragEvent) => void
  onDragOver?: (event: React.DragEvent) => void
  onDrop?: () => void
  onDragEnd?: () => void
  onDoubleClick?: () => void
}) {
  return (
    <div
      {...drag}
      // Middle click closes.
      onAuxClick={(event) => event.button === 1 && onClose()}
      className={cx(
        'group relative flex h-7 shrink-0 items-center rounded-md transition-colors duration-150',
        active ? 'bg-wash-strong text-foreground' : 'text-fg-muted hover:bg-wash hover:text-foreground',
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={label}
        title={title}
        onClick={onSelect}
        className="flex h-full items-center gap-1.5 rounded-md pr-7 pl-2 text-[12.5px] font-medium whitespace-nowrap"
      >
        <span className="flex shrink-0 [&>svg]:size-3.5">{icon}</span>
        <TabName text={label} italic={italic} />
        {extra}
      </button>
      <button
        type="button"
        aria-label={`Close ${title}`}
        title="Close"
        onClick={onClose}
        className={cx(
          'group/close absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded-[5px] hover:bg-danger-soft hover:text-danger',
          dirty || active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
        )}
      >
        {dirty ? (
          <>
            <span className="size-2 rounded-full bg-foreground group-hover/close:hidden" />
            <IconClose className="hidden size-3 group-hover/close:block" />
          </>
        ) : (
          <IconClose className="size-3" />
        )}
      </button>
    </div>
  )
}

/** The open files as header tabs: preview ones italic, unsaved ones dotted, draggable to reorder. */
export function FileTabs({
  tabs,
  showing,
  onSelect,
  onClose,
}: {
  tabs: EditorTabs
  showing: boolean
  onSelect: (target: string) => void
  onClose: (target: string) => void
}) {
  const [dragging, setDragging] = useState<string | null>(null)
  // Two open files with one name show their folders.
  const names = new Map<string, number>()
  for (const tab of tabs.tabs) {
    const name = parseTarget(tab.target).path.split('/').pop()!
    names.set(name, (names.get(name) ?? 0) + 1)
  }

  return tabs.tabs.map((tab) => {
    const { path, diff } = parseTarget(tab.target)
    const name = path.split('/').pop()!
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    const side = diff === 'working' ? ' (Working Tree)' : diff === 'staged' ? ' (Index)' : ''
    return (
      <HeaderTab
        key={tab.target}
        active={showing && tab.target === tabs.active}
        title={`${path}${side}`}
        icon={<EntryIcon name={name} />}
        italic={tab.preview}
        dirty={tabs.dirty.has(tab.target)}
        label={`${name}${side}`}
        extra={
          names.get(name)! > 1 && folder ? <span className="max-w-24 truncate text-[12px] font-normal text-fg-subtle">{folder}</span> : null
        }
        onSelect={() => onSelect(tab.target)}
        onClose={() => onClose(tab.target)}
        onDoubleClick={() => tabs.pin(tab.target)}
        draggable
        onDragStart={(event) => {
          setDragging(tab.target)
          event.dataTransfer.effectAllowed = 'move'
        }}
        onDragOver={(event) => dragging && event.preventDefault()}
        onDrop={() => dragging && tabs.move(dragging, tab.target)}
        onDragEnd={() => setDragging(null)}
      />
    )
  })
}

/** A row of header tabs, with `add` (a + button) after them. `selected` is kept in sight. */
export function TabStrip({
  label,
  add,
  selected,
  children,
}: {
  label: string
  add?: ReactNode
  selected?: string | null
  children: ReactNode
}) {
  const listRef = useRef<HTMLDivElement>(null)
  useSelectedTabInView(listRef, selected)
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
      >
        {children}
      </div>
      {add}
    </div>
  )
}

/** A page's favicon, or a globe when it has none. */
export function Favicon({ src }: { src: string | null }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src) return <IconGlobe />
  return <img src={src} alt="" onError={() => setFailed(src)} className="size-3.5 rounded-[2px] object-contain" />
}
