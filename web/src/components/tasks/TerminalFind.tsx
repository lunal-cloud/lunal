import { useEffect, useRef, useState } from 'react'
import { IconChevronDown, IconChevronUp, IconClose } from '@/icons'
import type { TerminalView, ViewState } from '@/lib/terminalPool'

const ACTION =
  'flex size-[22px] shrink-0 items-center justify-center rounded-[4px] text-fg-muted hover:bg-wash-strong hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent [&>svg]:size-3.5'

/** Finds text in a terminal and what's above its screen, the latest first. ⌘F opens it, Esc shuts it. */
export default function TerminalFind({ view, found }: { view: TerminalView; found: ViewState['found'] }) {
  const ref = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(() => view.selected)
  useEffect(() => {
    view.find(ref.current?.value ?? '', 'latest')
    const select = () => {
      ref.current?.focus()
      ref.current?.select()
    }
    select()
    // ⌘F again, from the terminal.
    return view.onFind(select)
  }, [view])

  const none = !found?.count
  return (
    <div
      role="search"
      className="absolute top-2 right-4 z-10 flex h-[30px] items-center gap-0.5 rounded-[4px] border border-border bg-background pr-1 pl-2"
    >
      <input
        ref={ref}
        value={text}
        spellCheck={false}
        placeholder="Find"
        aria-label="Find in the terminal"
        onChange={(event) => {
          setText(event.target.value)
          view.find(event.target.value, 'latest')
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') view.find(text, event.shiftKey ? 'down' : 'up')
          else if (event.key === 'Escape') view.closeFind()
          else if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === 'f') ref.current?.select()
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
        className="w-36 min-w-0 bg-transparent text-[13px] text-foreground outline-none placeholder:text-fg-faint"
      />
      <span className="min-w-9 px-1 text-right text-[11.5px] whitespace-nowrap text-fg-subtle tabular-nums" role="status">
        {text && found && (none ? 'None' : found.index < 0 ? `${found.count}+` : `${found.index + 1}/${found.count}`)}
      </span>
      <button
        type="button"
        className={ACTION}
        disabled={none}
        title="Previous (Enter)"
        aria-label="Previous"
        onClick={() => view.find(text, 'up')}
      >
        <IconChevronUp />
      </button>
      <button
        type="button"
        className={ACTION}
        disabled={none}
        title="Next (⇧Enter)"
        aria-label="Next"
        onClick={() => view.find(text, 'down')}
      >
        <IconChevronDown />
      </button>
      <button type="button" className={ACTION} title="Close (Esc)" aria-label="Close" onClick={() => view.closeFind()}>
        <IconClose />
      </button>
    </div>
  )
}
