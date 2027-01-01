import { Fragment, useEffect, useId, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import { PHONE, useMediaQuery } from '@/lib/media'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { LuKeyboard as IconKeyboard } from 'react-icons/lu'
import {
  IconAdd,
  IconArchive,
  IconArrowRight,
  IconBot,
  IconBranch,
  IconChat,
  IconChevronDown,
  IconChevronUp,
  IconClose,
  IconCode,
  IconCompose,
  IconConsole,
  IconCube,
  IconDesktop,
  IconEdit,
  IconFileSearch,
  IconFolder,
  IconGlobe,
  IconLayers,
  IconPanelLeftOpen,
  IconPanelRightOpen,
  IconSearch,
  IconSettings,
  IconStop,
  IconTerminal,
  IconUpload,
} from '@/icons'
import { IconButton } from '@/components/ui/Button'
import Shortcut from '@/components/ui/Shortcut'
import { cx } from '@/components/ui/cx'
import StatusIcon from '@/components/layout/StatusIcon'
import { ThreadMetaLine, useThreadMeta } from '@/components/layout/ThreadMeta'
import { SETTINGS_PAGES } from '@/components/settings/SettingsSidebar'
import { environmentsQuery, startsFrom } from '@/hooks/useEnvironments'
import { searchWords, TASKS_KEY, useThreadSearch, type TaskSummary, type ThreadSearchResult } from '@/hooks/useTasks'
import { wordRanges } from '@/lib/searchHighlight'
import { COMMANDS, type CommandId } from '@/lib/shortcuts/commands'
import { availableCommands, runCommand } from '@/lib/shortcuts/dispatcher'
import { keysFor, useShortcutHint } from '@/lib/shortcuts/store'
import { shortAge } from '@/lib/time'

/*
 * The command palette (⌘K): commands, pages, environments and threads in one
 * box at the middle of the screen. Threads are found by title at once (from
 * those loaded), then by the server, which also looks in what was said and
 * shows the message it found. The Threads heading's search button (and ⌘⇧K)
 * opens it on threads only; Backspace in the empty box widens it again.
 */

/** Where a search result says to open its thread: the chat and message it was found in, and the words to mark. */
export interface FindState {
  find: { chatId: string; messageId: string; words: string[] }
}

type Scope = 'all' | 'threads'
const OPEN_EVENT = 'lunal:command-palette'
/** Opens the palette: everything, or threads only. */
export const openCommandPalette = (scope: Scope = 'all') => window.dispatchEvent(new CustomEvent<Scope>(OPEN_EVENT, { detail: scope }))
export const openThreadSearch = () => openCommandPalette('threads')

const RECENT_KEY = 'lunal:recent-thread-searches'
const RECENT_MAX = 5
/** Latest threads offered before anything's typed. */
const LATEST_MAX = 5
/** How long typing pauses before the server is asked. */
const DEBOUNCE_MS = 200
/** Commands offered first, before anything's typed. */
const SUGGESTED: CommandId[] = ['task.new', 'threads.search', 'file.quickOpen', 'chat.new', 'shortcuts.open']

type Icon = ComponentType<{ className?: string }>
const COMMAND_ICONS: Partial<Record<CommandId, Icon>> = {
  'shortcuts.open': IconKeyboard,
  'settings.open': IconSettings,
  'sidebar.toggle': IconPanelLeftOpen,
  'task.new': IconCompose,
  'task.previous': IconChevronUp,
  'task.next': IconChevronDown,
  'threads.search': IconSearch,
  'view.chat': IconChat,
  'view.editor': IconCode,
  'view.browser': IconGlobe,
  'view.desktop': IconDesktop,
  'file.quickOpen': IconFileSearch,
  'panel.toggle': IconPanelRightOpen,
  'panel.files': IconFolder,
  'panel.search': IconSearch,
  'panel.changes': IconBranch,
  'terminal.toggle': IconTerminal,
  'chat.focusComposer': IconEdit,
  'chat.attach': IconUpload,
  'chat.stop': IconStop,
  'chat.new': IconAdd,
  'chat.previous': IconChevronUp,
  'chat.next': IconChevronDown,
  'editor.commandPalette': IconConsole,
}

/** The app's own pages, as the sidebar has them; then the settings pages. */
const APP_PAGES: { label: string; to: string; icon: Icon; keywords?: string }[] = [
  { label: 'Environments', to: '/environments', icon: IconLayers },
  { label: 'Agents', to: '/agents', icon: IconBot },
  { label: 'Sandboxes', to: '/sandboxes', icon: IconCube },
]

const readRecent = (): string[] => {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}
const writeRecent = (list: string[]) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    // Private mode: no history, then.
  }
}

/** Every thread loaded for the sidebar (archived ones too), newest first. */
const loadedThreads = (lists: [unknown, TaskSummary[] | undefined][]) => {
  const seen = new Map<string, TaskSummary>()
  for (const [, list] of lists) for (const task of Array.isArray(list) ? list : []) if (!seen.has(task.id)) seen.set(task.id, task)
  return [...seen.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** `text` with the words searched for in semibold. */
function Highlighted({ text, words }: { text: string; words: string[] }) {
  const parts: ReactNode[] = []
  let at = 0
  for (const [start, end] of wordRanges(text, words)) {
    if (start > at) parts.push(text.slice(at, start))
    parts.push(
      <mark key={start} className="bg-transparent font-semibold text-foreground">
        {text.slice(start, end)}
      </mark>,
    )
    at = end
  }
  if (at < text.length) parts.push(text.slice(at))
  return <>{parts}</>
}

/** The search button on the Threads heading. */
export function SearchThreadsButton() {
  const hint = useShortcutHint('threads.search')
  return (
    <IconButton
      label="Search threads"
      shortcut={hint}
      size="xs"
      onClick={(event) => {
        // Not a click on the list (which closes the phone drawer): the drawer closes as the box opens.
        event.stopPropagation()
        openThreadSearch()
      }}
      className="size-6! rounded-[6px]! text-fg-subtle hover:text-foreground"
    >
      <IconSearch className="size-3.5" />
    </IconButton>
  )
}

/** Mounted once, in the app shell: the palette, while it's open. */
export default function CommandPaletteHost({ onOpen }: { onOpen?: () => void }) {
  const [open, setOpen] = useState<{ scope: Scope; at: number } | null>(null)
  useEffect(() => {
    const show = (event: Event) => {
      setOpen({ scope: (event as CustomEvent<Scope>).detail ?? 'all', at: Date.now() })
      onOpen?.()
    }
    window.addEventListener(OPEN_EVENT, show)
    return () => window.removeEventListener(OPEN_EVENT, show)
  }, [onOpen])
  return open
    ? createPortal(
        <>
          <div aria-hidden className="fixed inset-0 z-[59] bg-[var(--scrim)]" />
          {/* Opened again while open: starts over in the asked scope. */}
          <Palette key={open.at} initialScope={open.scope} onClose={() => setOpen(null)} />
        </>,
        document.body,
      )
    : null
}

/** A row that does something when chosen: a command, a page, an environment. */
interface Action {
  kind: 'action'
  key: string
  section: string
  label: string
  description?: string
  icon: Icon
  /** Its keyboard shortcut. */
  shortcut?: string
  /** Typed words match these too. */
  keywords?: string
  run: () => void
}
type Row = { kind: 'recent'; term: string } | Action | { kind: 'thread'; result: ThreadSearchResult; section: string }

const sectionOf = (row: Row) => (row.kind === 'recent' ? 'Recent searches' : row.section)
const rowKey = (row: Row) =>
  row.kind === 'recent' ? `recent:${row.term}` : row.kind === 'action' ? row.key : `thread:${row.result.task.id}`

function Palette({ initialScope, onClose }: { initialScope: Scope; onClose: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const boxRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  // Back where you were when it closes, so a command acts there (and Escape returns you).
  const [returnTo] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  // What can be done where it was opened.
  const [commandIds] = useState(() => availableCommands().filter((id) => !(COMMANDS[id] as { hidden?: boolean }).hidden))
  const environments = useQuery(environmentsQuery)

  const [scope, setScope] = useState(initialScope)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [recent, setRecent] = useState(readRecent)
  const [active, setActive] = useState(0)
  /** Moved by the keys: the row scrolls into view. */
  const [byKeys, setByKeys] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  const close = (restoreFocus = true) => {
    onClose()
    if (restoreFocus) returnTo?.focus({ preventScroll: true })
  }
  useEffect(() => {
    const onDown = (event: MouseEvent) => !boxRef.current?.contains(event.target as Node) && close()
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  })

  const go = (to: string) => {
    close(false)
    void navigate(to)
  }
  const change = (value: string) => {
    setQuery(value)
    setActive(0)
    setByKeys(false)
  }
  const narrow = () => {
    setScope('threads')
    setActive(0)
    inputRef.current?.focus()
  }

  // Commands, pages and environments.
  const commands: Action[] = commandIds.map((id) => ({
    kind: 'action',
    key: `command:${id}`,
    section: 'Commands',
    label: COMMANDS[id].label,
    icon: COMMAND_ICONS[id] ?? IconArrowRight,
    shortcut: keysFor(id)[0],
    keywords: COMMANDS[id].group,
    // Search threads stays here, narrowed to threads.
    run:
      id === 'threads.search'
        ? narrow
        : () => {
            close()
            runCommand(id)
          },
  }))
  const pages: Action[] = [
    ...APP_PAGES.map((page) => ({ ...page, description: undefined as string | undefined })),
    ...SETTINGS_PAGES.filter((page) => !APP_PAGES.some((own) => own.label === page.label)).map((page) => ({
      label: page.label,
      to: page.to,
      icon: page.icon as Icon,
      keywords: page.keywords,
      description: 'Settings',
    })),
  ].map((page) => ({
    kind: 'action',
    key: `page:${page.to}`,
    section: 'Pages',
    label: page.label,
    description: page.description,
    icon: page.icon,
    keywords: page.keywords,
    run: () => go(page.to),
  }))
  const places: Action[] = [
    {
      kind: 'action',
      key: 'environment:new',
      section: 'Environments',
      label: 'New environment',
      icon: IconAdd,
      run: () => go('/environments/new'),
    },
    ...(environments.data ?? []).map((environment): Action => ({
      kind: 'action',
      key: `environment:${environment.id}`,
      section: 'Environments',
      label: environment.name,
      description: startsFrom(environment),
      icon: IconLayers,
      run: () => go(`/environments/${environment.id}`),
    })),
  ]

  // Threads: by title at once, from what's loaded; then the server's, which also finds them by their messages.
  const words = searchWords(query)
  const searching = words.length > 0
  const server = useThreadSearch(debounced)
  const serverCurrent = server.data !== undefined && debounced.trim() === query.trim() && query.trim().length >= 2
  const loaded = loadedThreads(queryClient.getQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY }))
  const threadRows = (results: ThreadSearchResult[], section: string): Row[] =>
    results.map((result) => ({ kind: 'thread', result, section }))

  const matches = (action: Action) => {
    const text = `${action.label} ${action.description ?? ''} ${action.section} ${action.keywords ?? ''}`.toLowerCase()
    return words.every((word) => text.includes(word))
  }

  let rows: Row[]
  if (searching) {
    const threads = threadRows(
      serverCurrent
        ? server.data!
        : loaded.filter((task) => words.every((word) => task.title.toLowerCase().includes(word))).map((task) => ({ task, match: null })),
      'Threads',
    )
    rows = scope === 'threads' ? threads : [...[...commands, ...pages, ...places].filter(matches), ...threads]
  } else {
    const recentRows = recent.map((term): Row => ({ kind: 'recent', term }))
    const latest = threadRows(
      loaded
        .filter((task) => !task.archived)
        .slice(0, LATEST_MAX)
        .map((task) => ({ task, match: null })),
      'Latest threads',
    )
    const suggested = SUGGESTED.flatMap((id) => commands.find((command) => command.key === `command:${id}`) ?? []).map((command) => ({
      ...command,
      section: 'Suggested',
    }))
    rows =
      scope === 'threads'
        ? [...recentRows, ...latest]
        : [
            ...suggested,
            ...latest,
            ...recentRows,
            ...commands.filter((command) => !suggested.some((pick) => pick.key === command.key)),
            ...pages,
            ...places,
          ]
  }
  const lit = Math.min(active, rows.length - 1)

  const remember = (value: string) => {
    const term = value.trim()
    if (!term) return
    const next = [term, ...recent.filter((item) => item.toLowerCase() !== term.toLowerCase())].slice(0, RECENT_MAX)
    setRecent(next)
    writeRecent(next)
  }
  const choose = (row: Row | undefined) => {
    if (!row) return
    if (row.kind === 'recent') return change(row.term)
    if (row.kind === 'action') return row.run()
    remember(query)
    const { task, match } = row.result
    const state: FindState | undefined = match ? { find: { chatId: match.chatId, messageId: match.messageId, words } } : undefined
    close(false)
    void navigate(`/tasks/${task.id}`, { state })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'Backspace' && !query && scope === 'threads') {
      event.preventDefault()
      setScope('all')
      setActive(0)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(rows[lit])
    } else if (rows.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setActive((lit + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
      setByKeys(true)
    }
  }

  // Where the thread search stands, under the rows.
  const threadsStatus = !searching
    ? null
    : query.trim().length < 2
      ? null
      : !serverCurrent
        ? 'Searching messages…'
        : server.isError
          ? 'Couldn’t search messages'
          : null
  const status = rows.length
    ? threadsStatus
    : !searching
      ? scope === 'threads'
        ? 'Type to search thread titles and messages'
        : null
      : query.trim().length < 2
        ? 'Keep typing to search messages'
        : (threadsStatus ?? 'No results')
  const optionId = (index: number) => `${listId}-${index}`
  const phone = useMediaQuery(PHONE)
  const placeholder =
    scope === 'threads'
      ? phone
        ? 'Search threads'
        : 'Search threads by title or message'
      : phone
        ? 'Search'
        : 'Search commands, pages and threads'

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-modal="true"
      aria-label={scope === 'threads' ? 'Search threads' : 'Command palette'}
      className="fixed top-[18vh] left-1/2 z-[60] w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-[14px] bg-surface text-[13.5px] shadow-popover"
    >
      <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
        <IconSearch className="size-4 shrink-0 text-fg-subtle" />
        {scope === 'threads' && (
          <span className="flex h-6 shrink-0 items-center gap-1 rounded-[6px] bg-wash pr-1 pl-2 text-[12.5px] font-medium text-fg-muted">
            Threads
            <button
              type="button"
              aria-label="Search everything"
              title="Search everything"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setScope('all')
                setActive(0)
              }}
              className="grid size-4 place-items-center rounded-[4px] text-fg-subtle hover:bg-wash-strong hover:text-foreground"
            >
              <IconClose className="size-3" />
            </button>
          </span>
        )}
        <input
          ref={inputRef}
          autoFocus
          type="text"
          role="combobox"
          aria-label={placeholder}
          aria-expanded={rows.length > 0}
          aria-controls={listId}
          aria-activedescendant={rows.length ? optionId(lit) : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          value={query}
          placeholder={placeholder}
          onChange={(event) => change(event.target.value)}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-fg-subtle focus-visible:outline-none"
        />
      </div>

      <ul id={listId} role="listbox" aria-label="Results" className="max-h-[min(26rem,55vh)] scroll-py-1.5 overflow-auto p-[5px]">
        {rows.map((row, index) => {
          const section = sectionOf(row)
          const selected = index === lit
          return (
            <Fragment key={`${section}:${rowKey(row)}`}>
              {(index === 0 || sectionOf(rows[index - 1]!) !== section) && (
                <li
                  role="presentation"
                  className={cx('flex items-center px-2.5 pb-1 text-[12px] font-medium text-fg-subtle', index > 0 ? 'pt-3' : 'pt-1.5')}
                >
                  {section}
                  {row.kind === 'recent' && (
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setRecent([])
                        writeRecent([])
                        setActive(0)
                      }}
                      className="ml-auto font-normal hover:text-foreground"
                    >
                      Clear
                    </button>
                  )}
                </li>
              )}
              <li
                id={optionId(index)}
                role="option"
                aria-selected={selected}
                // Its icon wiggles when the row is pointed at, not only the icon.
                data-jiggicon-trigger=""
                ref={selected && byKeys ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                onMouseMove={() => {
                  if (index === lit) return
                  setActive(index)
                  setByKeys(false)
                }}
                onMouseDown={(event) => {
                  event.preventDefault()
                  choose(row)
                }}
                className={cx(
                  'group/row flex cursor-pointer flex-col justify-center rounded-[8px] px-2.5 font-medium text-text',
                  row.kind === 'thread' ? 'gap-1 py-2' : 'h-9',
                  selected && 'bg-wash',
                )}
              >
                {row.kind === 'recent' ? (
                  <span className="flex min-w-0 items-center gap-3">
                    <RowIcon icon={IconSearch} selected={selected} />
                    <span className="min-w-0 truncate">{row.term}</span>
                  </span>
                ) : row.kind === 'action' ? (
                  <span className="flex min-w-0 items-center gap-3">
                    <RowIcon icon={row.icon} selected={selected} />
                    <span className="shrink-0 truncate">
                      <Highlighted text={row.label} words={words} />
                    </span>
                    {row.description && (
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-normal text-fg-subtle">{row.description}</span>
                    )}
                    {row.shortcut && <Shortcut keys={row.shortcut} className="ml-auto pl-3" />}
                  </span>
                ) : (
                  <ThreadRow result={row.result} words={words} />
                )}
              </li>
            </Fragment>
          )
        })}
        {status && (
          <li role="status" className="px-2.5 py-2 text-[13px] text-fg-subtle">
            {status}
          </li>
        )}
      </ul>

      {/* Keys to press: none on a touch screen. */}
      <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-[12px] text-fg-subtle touch:hidden">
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
        {scope === 'threads' && (
          <span className="ml-auto flex items-center gap-1.5">
            <Shortcut keys="backspace" />
            for everything
          </span>
        )}
      </div>
    </div>
  )
}

/** A row's icon, in a small tile. */
function RowIcon({ icon: Icon, selected }: { icon: Icon; selected: boolean }) {
  return (
    <span
      className={cx(
        'grid size-6 shrink-0 place-items-center rounded-[6px] transition-colors duration-100',
        selected ? 'text-foreground' : 'text-fg-subtle',
      )}
    >
      <Icon className="size-4" />
    </span>
  )
}

/** A thread as the sidebar shows it: its title and age, then its environment and its sandbox and agents; and the message found, if any. */
function ThreadRow({ result, words }: { result: ThreadSearchResult; words: string[] }) {
  const { task, match } = result
  const meta = useThreadMeta(task)
  return (
    <>
      <span className="flex min-w-0 items-center gap-2 leading-[18px]">
        {task.status === 'RUNNING' && <StatusIcon status={task.status} />}
        <span className="min-w-0 flex-1 truncate">
          <Highlighted text={task.title} words={words} />
        </span>
        <span className="shrink-0 text-[12px] font-normal text-fg-faint tabular-nums">
          {task.archived ? <IconArchive className="size-3.5" aria-label="Archived" /> : shortAge(task.updatedAt)}
        </span>
      </span>
      <ThreadMetaLine meta={meta} ringColor="var(--surface)" className="font-normal" />
      {match && (
        <span className="truncate text-[12.5px] font-normal text-fg-subtle">
          <span className={match.source === 'user' ? 'text-info' : 'text-success'}>{match.source === 'user' ? 'You:' : 'Agent:'}</span>{' '}
          <Highlighted text={match.snippet} words={words} />
        </span>
      )}
    </>
  )
}
