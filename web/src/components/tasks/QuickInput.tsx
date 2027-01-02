import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Shortcut from '@/components/ui/Shortcut'
import { cx } from '@/components/ui/cx'
import { answerQuickInput, fuzzyScore, useQuickInput, type QuickAsk } from '@/lib/quickInput'

/** Most rows shown at once. */
const SHOWN = 200

/** Draws the open quick input, if any: see lib/quickInput. */
export default function QuickInputHost() {
  const ask = useQuickInput()
  if (!ask) return null
  return createPortal(<QuickBox ask={ask} />, document.body)
}

function QuickBox({ ask }: { ask: QuickAsk }) {
  const [text, setText] = useState(ask.value ?? '')
  const [active, setActive] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const items = useMemo(() => {
    const query = text.trim().toLowerCase()
    if (!ask.items) return []
    const shown = ask.limit ?? SHOWN
    if (!query || query === ask.value?.toLowerCase()) {
      // The suggestions first, then everything else further down.
      const first = ask.suggested ?? []
      const rest = ask.items.filter((item) => !first.some((pick) => pick.value === item.value))
      return [...first, ...rest].slice(0, SHOWN)
    }
    if (ask.fuzzy) {
      const compact = query.replace(/\s+/g, '')
      return ask.items
        .map((item) => {
          // The name first, then the whole path.
          const name = fuzzyScore(compact, item.label.toLowerCase())
          const score = name >= 0 ? name + 10 : fuzzyScore(compact, item.value.toLowerCase())
          return { item, score }
        })
        .filter(({ score }) => score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, shown)
        .map(({ item }) => item)
    }
    const words = query.split(/\s+/)
    return ask.items
      .filter((item) => words.every((word) => `${item.label} ${item.description ?? ''} ${item.section ?? ''}`.toLowerCase().includes(word)))
      .slice(0, shown)
  }, [ask, text])

  useEffect(() => {
    // Back at the top, the first heading shows too.
    if (active === 0) listRef.current?.scrollTo({ top: 0 })
    else listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  useEffect(() => {
    const onDown = (event: MouseEvent) => !boxRef.current?.contains(event.target as Node) && answerQuickInput(null)
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  /** The command palette's look: bigger text and rows, with key hints. */
  const large = !!ask.centered

  const submit = () => {
    const picked = items[active]
    if (picked) answerQuickInput(picked.value)
    else if (ask.free && (text.trim() || ask.optional)) answerQuickInput(text.trim())
  }

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-modal="true"
      className={`fixed ${ask.centered ? 'top-[18vh]' : 'top-14'} left-1/2 z-[60] ${ask.centered ? 'w-[min(640px,calc(100vw-2rem))] p-2' : 'w-[min(600px,calc(100vw-2rem))] p-1.5'} -translate-x-1/2 rounded-lg border border-border bg-surface text-[13px] shadow-popover`}
    >
      <input
        autoFocus
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setActive(0)
        }}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            answerQuickInput(null)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            submit()
          } else if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
          }
        }}
        placeholder={ask.placeholder}
        aria-label={ask.placeholder}
        className={cx(
          'w-full rounded-[4px] border border-[#0078d4] bg-wash text-foreground outline-none placeholder:text-fg-faint',
          large ? 'h-10 rounded-md px-3 text-[15px]' : 'h-[28px] px-2',
        )}
      />
      {ask.items && (
        <ul
          ref={listRef}
          role="listbox"
          className={cx('mt-1 overflow-auto', large ? 'max-h-[min(18rem,50vh)] scroll-py-1' : 'max-h-[50vh]')}
        >
          {items.map((item, index) => (
            <Fragment key={item.value}>
              {item.section && item.section !== items[index - 1]?.section && (
                <li role="presentation" className={cx('px-3 pb-1 text-[12px] font-medium text-fg-subtle', index > 0 ? 'pt-3' : 'pt-1.5')}>
                  {item.section}
                </li>
              )}
              <li
                data-index={index}
                role="option"
                aria-selected={index === active}
                onMouseMove={() => setActive(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  answerQuickInput(item.value)
                }}
                className={cx(
                  'flex cursor-pointer items-center gap-2 rounded-[4px] px-2',
                  large ? 'h-9 rounded-md px-3 text-[14px]' : 'h-[24px]',
                  index === active && 'bg-[#0078d4] text-white',
                )}
              >
                {item.icon}
                <span className="shrink-0 truncate">{item.label}</span>
                {item.description && (
                  <span
                    className={`min-w-0 truncate ${large ? 'text-[13px]' : 'text-[12px]'} ${index === active ? 'text-white/75' : 'text-fg-subtle'}`}
                  >
                    {item.description}
                  </span>
                )}
                {item.hint && (
                  <kbd
                    className={`ml-auto shrink-0 pl-3 font-sans ${large ? 'text-[13px]' : 'text-[12px]'} ${index === active ? 'text-white/75' : 'text-fg-subtle'}`}
                  >
                    {item.hint}
                  </kbd>
                )}
              </li>
            </Fragment>
          ))}
          {!items.length && !ask.free && <li className="px-2 py-1 text-fg-subtle">No matching results</li>}
          {!items.length && ask.free && text.trim() && <li className="px-2 py-1 text-fg-subtle">Press Enter to use “{text.trim()}”</li>}
        </ul>
      )}
      {large && ask.items && (
        <div className="mt-1.5 flex items-center gap-4 border-t border-border px-3 pt-2 pb-1 text-[12px] text-fg-subtle">
          <span className="flex items-center gap-1.5">
            <Shortcut keys="arrowup" />
            <Shortcut keys="arrowdown" />
            to move
          </span>
          <span className="flex items-center gap-1.5">
            <Shortcut keys="enter" />
            to open
          </span>
          <span className="flex items-center gap-1.5">
            <Shortcut keys="escape" />
            to close
          </span>
        </div>
      )}
    </div>
  )
}
