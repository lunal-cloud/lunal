import { memo, useCallback, useMemo, type ReactNode } from 'react'
import { IconBranch, IconCheck, IconFile, IconFolder, IconMore, IconSearch } from '@/icons'
import DiffViewer from '@/components/tasks/DiffViewer'
import { EditorActionsContext } from '@/components/tasks/editorActions'
import FileViewer from '@/components/tasks/FileViewer'
import { PanelList } from '@/components/tasks/PanelBar'
import Menu, { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import type { EditorTabs, OpenOptions, Reveal } from '@/hooks/useEditorTabs'
import { useTaskChanges, type Task } from '@/hooks/useTasks'
import { getActiveEditor, updateEditorSettings, useEditorSettings, useEditorStatus } from '@/lib/editorState'
import { changeStyle, parseTarget } from '@/lib/gitStatus'
import { useKeys, useShortcutHint } from '@/lib/shortcuts/store'

/*
 * The editor: the open file under its breadcrumbs, and a
 * status bar. Its tabs are above it (TaskPage). Every open tab stays mounted (hidden when
 * not showing), so each keeps its unsaved edits, undo history and scroll.
 */

/** The app's own shortcuts shown here, as the user has them (see lib/shortcuts). */
const useAppHints = () => ({
  quickOpen: useShortcutHint('file.quickOpen', { typing: true }),
  search: useShortcutHint('panel.search', { typing: true }),
  commands: useShortcutHint('editor.commandPalette'),
})

export default function EditorArea({
  task,
  tabs,
  onOpenFile,
  onQuickOpen,
  onSearch,
  onOpen,
}: {
  task: Task
  tabs: EditorTabs
  onOpenFile: (target: string, options?: OpenOptions) => void
  onQuickOpen: () => void
  onSearch: () => void
  /** Opens a file list. Not given when one is already beside the editor. */
  onOpen?: (tool: 'files' | 'changes') => void
}) {
  const readOnly = task.status === 'RUNNING' || task.archived
  const menu = useMemo(() => <EditorMenu tabs={tabs} onQuickOpen={onQuickOpen} onSearch={onSearch} />, [tabs, onQuickOpen, onSearch])

  return (
    <EditorActionsContext.Provider value={menu}>
      <div className="flex h-full flex-col bg-background">
        <div className="relative min-h-0 flex-1">
          {tabs.tabs.length === 0 && <Welcome onQuickOpen={onQuickOpen} onSearch={onSearch} onOpen={onOpen} />}
          {tabs.tabs.map((tab) => (
            <div key={tab.target} className={tab.target === tabs.active ? 'flex h-full flex-col' : 'hidden'}>
              <TabBody
                task={task}
                target={tab.target}
                active={tab.target === tabs.active}
                readOnly={readOnly}
                reveal={tabs.reveals[tab.target]}
                setDirty={tabs.setDirty}
                onOpenFile={onOpenFile}
              />
            </div>
          ))}
        </div>
        {tabs.tabs.length > 0 && <StatusBar readOnly={readOnly} />}
      </div>
    </EditorActionsContext.Provider>
  )
}

/** One tab's file or diff. Memoized: typing in one tab doesn't redraw the others. */
const TabBody = memo(function TabBody({
  task,
  target,
  active,
  readOnly,
  reveal,
  setDirty,
  onOpenFile,
}: {
  task: Task
  target: string
  active: boolean
  readOnly: boolean
  reveal?: Reveal
  setDirty: (target: string, dirty: boolean) => void
  onOpenFile: (target: string, options?: OpenOptions) => void
}) {
  const { changes } = useTaskChanges(task)
  const { path, diff } = parseTarget(target)
  const onDirtyChange = useCallback((dirty: boolean) => setDirty(target, dirty), [setDirty, target])
  const openFile = useCallback((file: string) => onOpenFile(file, { pin: true }), [onOpenFile])
  const change = changes.get(path)

  return diff ? (
    <DiffViewer
      taskId={task.id}
      path={path}
      side={diff}
      readOnly={readOnly}
      active={active}
      onDirtyChange={onDirtyChange}
      onOpenFile={openFile}
    />
  ) : (
    <FileViewer
      taskId={task.id}
      path={path}
      readOnly={readOnly}
      active={active}
      reveal={reveal}
      onDirtyChange={onDirtyChange}
      changeLabel={change ? changeStyle(change) : undefined}
    />
  )
})

/** The editor's "…" menu, at the right of each file's header row. */
function EditorMenu({ tabs, onQuickOpen, onSearch }: { tabs: EditorTabs; onQuickOpen: () => void; onSearch: () => void }) {
  const settings = useEditorSettings()
  const hints = useAppHints()
  const all = tabs.tabs.map((tab) => tab.target)
  const check = (on: boolean) => (on ? <IconCheck className="size-3.5" /> : undefined)
  return (
    <Menu
      dense
      width="w-60"
      trigger={(props) => (
        <button type="button" {...props} aria-label="More actions" title="More Actions…" className="btn btn-ghost btn-xs btn-icon">
          <IconMore className="size-3.5" />
        </button>
      )}
    >
      <MenuItem onSelect={onQuickOpen} hint={hints.quickOpen}>
        Go to File…
      </MenuItem>
      <MenuItem onSelect={onSearch} hint={hints.search}>
        Search in Files
      </MenuItem>
      <MenuItem onSelect={() => runCommand('editor.action.quickCommand')} hint={hints.commands} disabled={!getActiveEditor()}>
        Command Palette…
      </MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => updateEditorSettings({ wordWrap: !settings.wordWrap })} hint={check(settings.wordWrap)}>
        Word Wrap
      </MenuItem>
      <MenuItem onSelect={() => updateEditorSettings({ minimap: !settings.minimap })} hint={check(settings.minimap)}>
        Minimap
      </MenuItem>
      <MenuItem onSelect={() => updateEditorSettings({ stickyScroll: !settings.stickyScroll })} hint={check(settings.stickyScroll)}>
        Sticky Scroll
      </MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => tabs.close(all.filter((target) => target !== tabs.active))} disabled={all.length < 2}>
        Close Other Files
      </MenuItem>
      <MenuItem onSelect={() => tabs.close(all.filter((target) => !tabs.dirty.has(target)))} disabled={!all.length}>
        Close Saved Files
      </MenuItem>
      <MenuItem onSelect={() => tabs.close(all)} disabled={!all.length}>
        Close All Files
      </MenuItem>
    </Menu>
  )
}

/** Runs a Monaco command on the editor last focused. */
const runCommand = (id: string) => {
  const editor = getActiveEditor()
  if (!editor) return
  editor.focus()
  editor.trigger('menu', id, null)
}

const LANGUAGES: Record<string, string> = {
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  html: 'HTML',
  markdown: 'Markdown',
  python: 'Python',
  yaml: 'YAML',
  shell: 'Shell Script',
  dockerfile: 'Dockerfile',
  plaintext: 'Plain Text',
  sql: 'SQL',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  csharp: 'C#',
  ruby: 'Ruby',
  php: 'PHP',
  xml: 'XML',
  ini: 'Ini',
  graphql: 'GraphQL',
  kotlin: 'Kotlin',
  swift: 'Swift',
}

/** The status bar: cursor, selection, indentation, encoding, line endings, language. */
function StatusBar({ readOnly }: { readOnly: boolean }) {
  const status = useEditorStatus()
  return (
    <div className="flex h-[22px] shrink-0 items-center justify-end gap-0.5 border-t border-border bg-tray px-2 text-[12px] text-fg-muted">
      {readOnly && <StatusItem title="The agent is working on this repo">Read-only</StatusItem>}
      <span className="flex-1" />
      {status && (
        <>
          <StatusItem title="Go to Line/Column" onClick={() => runCommand('editor.action.gotoLine')}>
            Ln {status.line}, Col {status.column}
            {status.selected > 0 && ` (${status.selected} selected)`}
            {status.selections > 1 && ` ${status.selections} selections`}
          </StatusItem>
          <StatusItem title="Indentation">{status.insertSpaces ? `Spaces: ${status.tabSize}` : `Tab Size: ${status.tabSize}`}</StatusItem>
          <StatusItem title="Encoding">UTF-8</StatusItem>
          <StatusItem title="End of Line Sequence">{status.eol}</StatusItem>
          <StatusItem title="Language Mode">{LANGUAGES[status.language] ?? status.language}</StatusItem>
        </>
      )}
    </div>
  )
}

function StatusItem({ title, onClick, children }: { title: string; onClick?: () => void; children: ReactNode }) {
  const className = 'flex h-full items-center rounded-[3px] px-1.5 whitespace-nowrap'
  return onClick ? (
    <button type="button" title={title} onClick={onClick} className={`${className} hover:bg-wash-strong hover:text-foreground`}>
      {children}
    </button>
  ) : (
    <span title={title} className={className}>
      {children}
    </span>
  )
}

/** No file open: what to do from here, as the panel's own list. */
function Welcome({
  onQuickOpen,
  onSearch,
  onOpen,
}: {
  onQuickOpen: () => void
  onSearch: () => void
  onOpen?: (tool: 'files' | 'changes') => void
}) {
  const quickOpen = useKeys('file.quickOpen')[0]
  const search = useKeys('panel.search')[0]
  const files = useKeys('panel.files')[0]
  const changes = useKeys('panel.changes')[0]
  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto px-6 select-none">
      <PanelList
        rows={[
          { label: 'Go to file', icon: <IconFile />, shortcut: quickOpen, onSelect: onQuickOpen },
          { label: 'Search in files', icon: <IconSearch />, shortcut: search, onSelect: onSearch },
          ...(onOpen
            ? [
                { label: 'Browse files', icon: <IconFolder />, shortcut: files, onSelect: () => onOpen('files') },
                { label: 'See changes', icon: <IconBranch />, shortcut: changes, onSelect: () => onOpen('changes') },
              ]
            : []),
        ]}
      />
    </div>
  )
}
