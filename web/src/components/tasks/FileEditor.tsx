import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { IconBranch, IconChevronRight, IconCopy, IconDelete, IconError, IconFolder, IconReload, IconRename } from '@/icons'
import PanelNote from '@/components/tasks/PanelNote'
import UiSpinner from '@/components/ui/Spinner'
import { ContextMenu, MenuItem, MenuSeparator } from '@/components/ui/Menu'
import {
  useExplorerActions,
  usePrefetchTaskDir,
  useTaskChanges,
  useTaskDir,
  type DirListing,
  type FileEntry,
  type Task,
} from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { formatSize } from '@/lib/format'
import { CollapseAllGlyph, EntryIcon, NewFileGlyph, NewFolderGlyph, TreeSkeleton } from '@/components/tasks/fileBits'
import { changeStyle, parseTarget } from '@/lib/gitStatus'
import type { OpenOptions } from '@/hooks/useEditorTabs'
import SourceControl from '@/components/tasks/SourceControl'
import { confirm } from '@/components/ui/ConfirmDialog'

export type Changes = Map<string, string>

/** What's being typed into the tree: a new file or folder's name, or a new name. */
type Editing = { kind: 'new'; parent: string; type: 'file' | 'dir' } | { kind: 'rename'; path: string; type: 'file' | 'dir' }

type Target = { path: string; type: 'file' | 'dir' }

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

interface Explorer {
  taskId: string
  expanded: Set<string>
  toggle: (path: string) => void
  /** The entry last clicked: new files go in it (or beside it). */
  focus: Target | null
  setFocus: (target: Target) => void
  editing: Editing | null
  setEditing: (editing: Editing | null) => void
  openMenu: (event: MouseEvent, target: Target | null) => void
  onKey: (event: KeyboardEvent, target: Target) => void
  submit: (name: string) => Promise<string | null>
}
const ExplorerContext = createContext<Explorer | null>(null)
const useExplorer = () => useContext(ExplorerContext)!

/** The repo in the task's sandbox, as a lazy tree (`all`) or the changed files (`changes`). */
export function FileTree({
  task,
  mode,
  selected,
  onOpen,
  onRemoved,
}: {
  task: Task
  mode: 'all' | 'changes'
  selected: string | null
  onOpen: (path: string, options?: OpenOptions) => void
  /** Files or folders deleted, or renamed (to `renamedTo`): their tabs go. */
  onRemoved?: (paths: string[], renamedTo?: string) => void
}) {
  const { changes, root } = useTaskChanges(task)

  // While the sandbox starts and clones, or the first listing loads: the tree's shape.
  if (!task.sandbox?.workPath) {
    if (task.status === 'RUNNING') return <TreeSkeleton />
    return mode === 'changes' ? (
      <PanelNote icon={<IconBranch />} title="No changes yet" hint="They show up once the sandbox is ready" />
    ) : (
      <PanelNote icon={<IconFolder />} title="No files yet" hint="They show up once the sandbox is ready" />
    )
  }
  if (root.isLoading) return <TreeSkeleton />
  if (root.isError)
    return <PanelNote icon={<IconError />} title="Couldn't load files" hint={apiErrorMessage(root.error, 'Try again in a moment')} />
  if (mode === 'changes') return <SourceControl task={task} changes={changes} selected={selected} onOpen={onOpen} />
  return <Explorer task={task} listing={root.data!} changes={changes} selected={selected} onOpen={onOpen} onRemoved={onRemoved} />
}

/** The explorer: the tree, a toolbar, a right-click menu, and names typed in place. */
function Explorer({
  task,
  listing,
  changes,
  selected,
  onOpen,
  onRemoved,
}: {
  task: Task
  listing: DirListing
  changes: Changes
  selected: string | null
  onOpen: (path: string, options?: OpenOptions) => void
  onRemoved?: (paths: string[], renamedTo?: string) => void
}) {
  const actions = useExplorerActions(task.id)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [focus, setFocus] = useState<Target | null>(null)
  const [editing, setEditingState] = useState<Editing | null>(null)
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; target: Target | null } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const toggle = useCallback(
    (path: string) =>
      setExpanded((set) => {
        const next = new Set(set)
        if (!next.delete(path)) next.add(path)
        return next
      }),
    [],
  )
  /** Opens a folder and every folder above it. */
  const reveal = useCallback(
    (folder: string) =>
      setExpanded((set) => {
        const next = new Set(set)
        for (let path = folder; path; path = parentOf(path)) next.add(path)
        return next
      }),
    [],
  )
  const setEditing = useCallback(
    (next: Editing | null) => {
      if (next?.kind === 'new') reveal(next.parent)
      setEditingState(next)
    },
    [reveal],
  )

  /** Where "New File" puts it: in the focused folder, or beside the focused file. */
  const folderFor = (target: Target | null) => (!target ? '' : target.type === 'dir' ? target.path : parentOf(target.path))
  const startNew = (type: 'file' | 'dir', target: Target | null = focus) => setEditing({ kind: 'new', parent: folderFor(target), type })

  const remove = async (target: Target) => {
    const name = target.path.split('/').pop()
    const what = target.type === 'dir' ? `the folder "${name}" and everything in it` : `"${name}"`
    if (!(await confirm({ title: `Delete ${what}?`, description: "This can't be undone.", confirmLabel: 'Delete' }))) return
    try {
      await actions.remove.mutateAsync({ paths: [target.path] })
      onRemoved?.([target.path])
      if (focus?.path === target.path || focus?.path.startsWith(`${target.path}/`)) setFocus(null)
    } catch (error) {
      window.alert(apiErrorMessage(error, "Couldn't delete it."))
    }
  }

  const absolutePath = (path: string) => `${task.sandbox!.workPath}${path ? `/${path}` : ''}`
  const copy = (text: string) => void navigator.clipboard?.writeText(text)

  /** Commits what was typed. Returns an error to show, or null when done. */
  const submit = async (raw: string) => {
    if (!editing) return null
    const name = raw.trim().replace(/^\/+|\/+$/g, '')
    if (!name) {
      setEditingState(null)
      return null
    }
    if (name.split('/').some((part) => part === '.' || part === '..')) return 'A name can’t be "." or "..".'
    try {
      if (editing.kind === 'new') {
        const path = editing.parent ? `${editing.parent}/${name}` : name
        await actions.create.mutateAsync({ path, kind: editing.type })
        setEditingState(null)
        if (editing.type === 'dir') reveal(path)
        else {
          reveal(parentOf(path))
          onOpen(path, { pin: true })
        }
        setFocus({ path, type: editing.type })
      } else {
        const to = parentOf(editing.path) ? `${parentOf(editing.path)}/${name}` : name
        if (to === editing.path) {
          setEditingState(null)
          return null
        }
        await actions.rename.mutateAsync({ from: editing.path, to })
        setEditingState(null)
        reveal(parentOf(to))
        onRemoved?.([editing.path], to)
        setFocus({ path: to, type: editing.type })
      }
      return null
    } catch (error) {
      return apiErrorMessage(error, 'That didn’t work.')
    }
  }

  const onKey = (event: KeyboardEvent, target: Target) => {
    if (event.key === 'F2' || (event.key === 'Enter' && event.metaKey)) {
      event.preventDefault()
      setEditing({ kind: 'rename', path: target.path, type: target.type })
    } else if (event.key === 'Delete' || (event.key === 'Backspace' && (event.metaKey || event.ctrlKey))) {
      event.preventDefault()
      void remove(target)
    }
  }

  const openMenu = (event: MouseEvent, target: Target | null) => {
    event.preventDefault()
    event.stopPropagation()
    if (target) setFocus(target)
    setMenu({ at: { x: event.clientX, y: event.clientY }, target })
  }

  const explorer: Explorer = {
    taskId: task.id,
    expanded,
    toggle,
    focus,
    setFocus,
    editing,
    setEditing,
    openMenu,
    onKey,
    submit,
  }
  const target = menu?.target ?? null

  return (
    <ExplorerContext.Provider value={explorer}>
      <div className="flex min-h-full flex-col" onContextMenu={(event) => openMenu(event, null)}>
        <div className="group/explorer sticky top-0 z-10 flex h-[30px] shrink-0 items-center gap-0.5 bg-background pr-2 pl-3">
          <span className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-fg-muted uppercase">Explorer</span>
          <ToolButton label="New File…" onClick={() => startNew('file')}>
            <NewFileGlyph />
          </ToolButton>
          <ToolButton label="New Folder…" onClick={() => startNew('dir')}>
            <NewFolderGlyph />
          </ToolButton>
          <ToolButton label="Refresh Explorer" onClick={actions.refresh}>
            <IconReload />
          </ToolButton>
          <ToolButton label="Collapse Folders in Explorer" onClick={() => setExpanded(new Set())}>
            <CollapseAllGlyph />
          </ToolButton>
        </div>
        <ul className="flex flex-1 flex-col gap-px px-1.5 pb-1.5 text-[13px]" role="tree">
          <DirChildren
            folder=""
            listing={listing}
            depth={0}
            changes={changes}
            selected={selected && parseTarget(selected).path}
            onOpen={onOpen}
          />
        </ul>
      </div>
      <ContextMenu at={menu?.at ?? null} onClose={closeMenu}>
        <MenuItem icon={<NewFileGlyph />} onSelect={() => startNew('file', target)}>
          New File…
        </MenuItem>
        <MenuItem icon={<NewFolderGlyph />} onSelect={() => startNew('dir', target)}>
          New Folder…
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<IconCopy />} onSelect={() => copy(absolutePath(target?.path ?? ''))}>
          Copy Path
        </MenuItem>
        <MenuItem icon={<IconCopy />} onSelect={() => copy(target?.path || '.')}>
          Copy Relative Path
        </MenuItem>
        {target && (
          <>
            <MenuSeparator />
            <MenuItem icon={<IconRename />} hint="F2" onSelect={() => setEditing({ kind: 'rename', path: target.path, type: target.type })}>
              Rename…
            </MenuItem>
            <MenuItem icon={<IconDelete />} danger hint="⌘⌫" onSelect={() => void remove(target)}>
              Delete
            </MenuItem>
          </>
        )}
      </ContextMenu>
    </ExplorerContext.Provider>
  )
}

function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="flex size-[22px] shrink-0 items-center justify-center rounded-[4px] text-fg-muted opacity-0 group-hover/explorer:opacity-100 touch:opacity-100 hover:bg-wash-strong hover:text-foreground focus-visible:opacity-100 [&_svg]:size-4"
    >
      {children}
    </button>
  )
}

/** A name typed in place: a new entry's, or a rename. Enter or leaving it commits; Escape cancels. */
function NameInput({ initial, type, depth, folder }: { initial: string; type: 'file' | 'dir'; depth: number; folder?: boolean }) {
  const { submit, setEditing } = useExplorer()
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)

  useEffect(() => {
    const input = ref.current
    if (!input) return
    input.focus()
    // The name without its extension is selected.
    const dot = type === 'file' ? initial.lastIndexOf('.') : -1
    input.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial, type])

  const commit = async () => {
    if (done.current || busy) return
    setBusy(true)
    const problem = await submit(value)
    setBusy(false)
    if (problem) {
      setError(problem)
      ref.current?.focus()
    } else done.current = true
  }

  return (
    <li className="relative" style={{ paddingLeft: 6 + depth * 14 + (folder ? 0 : 20) }}>
      <div className="flex h-7 items-center gap-1.5 pr-1">
        {folder && <IconChevronRight className="size-3.5 shrink-0 text-fg-faint" />}
        <EntryIcon name={value || (type === 'dir' ? 'folder' : 'file')} folder={type === 'dir'} />
        <input
          ref={ref}
          value={value}
          disabled={busy}
          spellCheck={false}
          aria-label={type === 'dir' ? 'Folder name' : 'File name'}
          aria-invalid={!!error}
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter') void commit()
            else if (event.key === 'Escape') {
              done.current = true
              setEditing(null)
            }
          }}
          onBlur={() => !error && void commit()}
          className={`h-6 min-w-0 flex-1 rounded-[3px] border bg-background px-1.5 text-[13px] text-foreground outline-none ${
            error ? 'border-danger' : 'border-info'
          }`}
        />
      </div>
      {error && (
        <p role="alert" className="mt-0.5 mr-1 rounded-[3px] border border-danger bg-danger-soft px-2 py-1 text-[12px] text-danger">
          {error}
        </p>
      )}
    </li>
  )
}

/** Subfolders of an open folder loaded ahead of time. */
const PREFETCH_SUBFOLDERS = 12

function DirChildren({
  folder,
  listing,
  depth,
  changes,
  selected,
  onOpen,
}: {
  folder: string
  listing: DirListing
  depth: number
  changes: Changes
  selected: string | null
  onOpen: (path: string, options?: OpenOptions) => void
}) {
  const { taskId, editing } = useExplorer()
  const prefetch = usePrefetchTaskDir(taskId)
  // Load the first subfolders in the background: the next one you open is likely among them.
  useEffect(() => {
    listing.entries
      .filter((entry) => entry.type === 'dir')
      .slice(0, PREFETCH_SUBFOLDERS)
      .forEach((entry) => prefetch(entry.path))
  }, [listing, prefetch])

  const adding = editing?.kind === 'new' && editing.parent === folder ? editing : null
  if (listing.entries.length === 0 && !adding) {
    return (
      <li className="py-1 text-xs text-fg-faint" style={{ paddingLeft: 12 + depth * 14 }}>
        Empty
      </li>
    )
  }
  return (
    <>
      {adding && <NameInput key={`new-${adding.type}`} initial="" type={adding.type} depth={depth} folder={adding.type === 'dir'} />}
      {listing.entries.map((entry) =>
        entry.type === 'dir' ? (
          <DirNode key={entry.path} entry={entry} depth={depth} changes={changes} selected={selected} onOpen={onOpen} />
        ) : (
          <FileRow
            key={entry.path}
            entry={entry}
            depth={depth}
            change={changes.get(entry.path)}
            selected={entry.path === selected}
            onOpen={onOpen}
          />
        ),
      )}
      {listing.truncated && (
        <li className="py-1 text-xs text-fg-faint" style={{ paddingLeft: 12 + depth * 14 }}>
          Too many entries; showing the first 2000.
        </li>
      )}
    </>
  )
}

function DirNode({
  entry,
  depth,
  changes,
  selected,
  onOpen,
}: {
  entry: FileEntry
  depth: number
  changes: Changes
  selected: string | null
  onOpen: (path: string, options?: OpenOptions) => void
}) {
  const { taskId, expanded, toggle, setFocus, editing, openMenu, onKey } = useExplorer()
  const open = expanded.has(entry.path)
  const listing = useTaskDir(taskId, entry.path, open)
  const prefetch = usePrefetchTaskDir(taskId)
  const prefix = `${entry.path}/`
  const containsChanges = useMemo(() => [...changes.keys()].some((path) => path.startsWith(prefix)), [changes, prefix])
  const target: Target = { path: entry.path, type: 'dir' }
  const renaming = editing?.kind === 'rename' && editing.path === entry.path

  return (
    <li role="treeitem" aria-expanded={open}>
      {renaming ? (
        <ul>
          <NameInput initial={entry.name} type="dir" depth={depth} folder />
        </ul>
      ) : (
        <button
          type="button"
          onClick={() => {
            setFocus(target)
            toggle(entry.path)
          }}
          onContextMenu={(event) => openMenu(event, target)}
          onKeyDown={(event) => onKey(event, target)}
          // Pointing at a folder starts loading it, ahead of the click.
          onPointerEnter={() => prefetch(entry.path)}
          onFocus={() => prefetch(entry.path)}
          className={`flex h-7 w-full items-center gap-1.5 rounded-lg pr-2 text-left transition-colors hover:bg-wash focus-visible:outline-offset-[-2px]`}
          style={{ paddingLeft: 6 + depth * 14 }}
        >
          <IconChevronRight
            className={`size-3.5 shrink-0 text-fg-faint transition-transform duration-200 ease-soft ${open ? 'rotate-90' : ''}`}
          />
          <EntryIcon name={entry.name} folder open={open} />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          {containsChanges && <span className="size-1.5 shrink-0 rounded-full bg-warning" title="Contains changes" />}
        </button>
      )}
      {open && (
        <ul role="group" className="flex flex-col gap-px pt-px">
          {listing.isLoading ? (
            // Shown only if the folder is slow: most open before it would appear.
            <li
              className="flex h-7 animate-blur-in items-center text-fg-subtle [animation-delay:400ms]"
              style={{ paddingLeft: 28 + depth * 14 }}
            >
              <UiSpinner className="size-3.5" />
            </li>
          ) : listing.isError ? (
            <li className="py-1 text-[12.5px] text-danger" style={{ paddingLeft: 28 + depth * 14 }}>
              {apiErrorMessage(listing.error, "Couldn't load this folder.")}
            </li>
          ) : (
            listing.data && (
              <DirChildren
                folder={entry.path}
                listing={listing.data}
                depth={depth + 1}
                changes={changes}
                selected={selected}
                onOpen={onOpen}
              />
            )
          )}
        </ul>
      )}
    </li>
  )
}

function FileRow({
  entry,
  depth,
  change,
  selected,
  onOpen,
}: {
  entry: FileEntry
  depth: number
  change?: string
  selected: boolean
  onOpen: (path: string, options?: OpenOptions) => void
}) {
  const { setFocus, editing, openMenu, onKey } = useExplorer()
  const style = change ? changeStyle(change) : null
  const target: Target = { path: entry.path, type: 'file' }
  if (editing?.kind === 'rename' && editing.path === entry.path) return <NameInput initial={entry.name} type="file" depth={depth} />
  return (
    <li role="treeitem">
      <button
        type="button"
        onClick={() => {
          setFocus(target)
          onOpen(entry.path)
        }}
        onDoubleClick={() => onOpen(entry.path, { pin: true })}
        onContextMenu={(event) => openMenu(event, target)}
        onKeyDown={(event) => onKey(event, target)}
        aria-current={selected || undefined}
        className={`flex h-7 w-full items-center gap-1.5 rounded-lg pr-2 text-left transition-colors focus-visible:outline-offset-[-2px] ${
          selected ? 'bg-wash-strong font-medium text-foreground' : 'hover:bg-wash'
        }`}
        style={{ paddingLeft: 6 + depth * 14 + 20 }}
        title={`${entry.path} · ${formatSize(entry.size)}`}
      >
        <EntryIcon name={entry.name} />
        <span className={`min-w-0 flex-1 truncate ${style?.className ?? ''}`}>{entry.name}</span>
        {style && (
          <span className={`shrink-0 font-mono text-[11px] font-semibold ${style.className}`} title={style.title}>
            {style.label}
          </span>
        )}
      </button>
    </li>
  )
}
