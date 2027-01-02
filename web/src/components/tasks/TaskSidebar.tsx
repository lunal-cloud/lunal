import { lazy, Suspense, useState, type CSSProperties, type ReactNode } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { IconReload, IconTerminal } from '@/icons'
import { PanelBar, PanelStart, type PanelTabsState } from '@/components/tasks/PanelBar'
import PanelNote from '@/components/tasks/PanelNote'
import { FileTree } from '@/components/tasks/FileEditor'
import SearchPanel from '@/components/tasks/SearchPanel'
import SidebarResizer from '@/components/tasks/SidebarResizer'
import { IconButton } from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import { Loading } from '@/components/ui/Spinner'
import type { OpenOptions } from '@/hooks/useEditorTabs'
import type { SavedTerminals, SidebarTab } from '@/lib/taskLayout'
import { parseTarget } from '@/lib/gitStatus'
import { FILE_LIST } from '@/lib/sidebarWidth'
import { listsFiles, type PanelTool } from '@/lib/taskPanel'
import { taskFilesKey, taskGitKey, type Task } from '@/hooks/useTasks'

const REFRESH_LABEL: Record<SidebarTab, string> = {
  files: 'Refresh files',
  search: 'Refresh search results',
  changes: 'Refresh changes',
  terminal: 'Reconnect terminals',
}

// xterm.js only loads once someone opens a terminal.
const TerminalPanel = lazy(() => import('@/components/tasks/TerminalPanel'))

/**
 * The task's right panel, everything but the chat: the file tree, search, the
 * changed files and terminals, and (as `children`) the editor, browser and
 * desktop, each in a tab. What has a tab stays mounted while you switch (or hide
 * the panel), so open folders stay open and shells keep running.
 */
export default function TaskSidebar({
  task,
  visible,
  tool,
  bar,
  split,
  selectedFile,
  onOpenFile,
  onFilesRemoved,
  searchNonce,
  terminalStarted,
  terminals,
  onAdoptShells,
  terminalQuiet,
  onClose,
  children,
}: {
  task: Task
  /** The panel is on screen. */
  visible: boolean
  /** The tab showing, or null with none open. */
  tool: PanelTool | null
  bar: PanelTabsState
  /** Wide enough for the editor beside the file lists. */
  split: boolean
  selectedFile: string | null
  onOpenFile: (path: string, options?: OpenOptions) => void
  /** Files deleted or renamed in the explorer. */
  onFilesRemoved: (paths: string[], renamedTo?: string) => void
  /** Changes when ⌘⇧F asks for the search box. */
  searchNonce: number
  terminalStarted: boolean
  terminals: SavedTerminals | null
  /** The shells running in the sandbox: those without a tab get one. */
  onAdoptShells: (sids: string[]) => void
  /** The terminals opened with the page, not by a click: they don't take the keyboard. */
  terminalQuiet: boolean
  onClose: () => void
  /** The editor, browser and desktop, each hiding itself when it isn't the tool. */
  children: ReactNode
}) {
  const queryClient = useQueryClient()
  const listShown = listsFiles(tool) || tool === 'terminal'
  const beside = split && listsFiles(tool)
  const [listWidth, setListWidth] = useState(FILE_LIST.read)
  /** The file (or diff) open in the editor. */
  const openFile = bar.files.active ? parseTarget(bar.files.active) : null
  const filesKey = taskFilesKey(task.id)
  const gitKey = taskGitKey(task.id)
  const fetching =
    useIsFetching({
      queryKey:
        tool === 'editor'
          ? openFile?.diff
            ? [...gitKey, 'file']
            : [...filesKey, 'file', openFile?.path]
          : tool === 'changes'
            ? gitKey
            : [...filesKey, tool === 'search' ? 'search' : 'dir'],
    }) > 0 &&
    (listsFiles(tool) || tool === 'editor')
  /** Reloads what the open tab shows, with the file beside it. Unsaved edits stay. */
  const refresh = () => {
    // Dialed again: their shells keep running.
    if (tool === 'terminal') return void import('@/lib/terminalPool').then(({ restartTerminals }) => restartTerminals(task.id))
    const reload = (queryKey: readonly unknown[]) => void queryClient.invalidateQueries({ queryKey })
    if (openFile && (tool === 'editor' || beside)) {
      reload([...filesKey, 'file', openFile.path])
      if (openFile.diff) reload([...gitKey, 'file'])
    }
    if (tool === 'search') return reload([...filesKey, 'search'])
    // With git's mark on each file, the open one's too.
    reload([...filesKey, 'dir'])
    if (tool === 'changes') reload(gitKey)
  }
  /** Something here to reload. */
  const refreshes = tool === 'editor' ? !!openFile : tool === 'terminal' ? !!task.sandbox : listShown
  return (
    <div className="flex h-full flex-col bg-background">
      <PanelBar state={bar} onClose={onClose}>
        {/* On every tab, so the buttons stay put. The browser and desktop have their own. */}
        {tool && (
          <IconButton
            label={tool === 'editor' ? 'Refresh file' : listShown ? REFRESH_LABEL[tool as SidebarTab] : 'Refresh'}
            onClick={refresh}
            disabled={!refreshes}
          >
            <IconReload className={fetching ? 'animate-spin' : undefined} />
          </IconButton>
        )}
      </PanelBar>

      <div className="flex min-h-0 flex-1">
        <div
          className={cx(
            'relative min-h-0 min-w-0 flex-col',
            listShown ? 'flex' : 'hidden',
            beside ? 'w-[min(var(--sidebar-width),calc(100%-360px))] shrink-0 border-r border-border' : 'flex-1',
          )}
          style={{ '--sidebar-width': `${listWidth}px` } as CSSProperties}
          data-sidebar-width
        >
          {beside && <SidebarResizer width={listWidth} onResize={setListWidth} edge="right" limits={FILE_LIST} label="Resize list" />}
          {(['files', 'changes'] as const)
            .filter((mode) => bar.tabs.includes(mode))
            .map((mode) => (
              <div key={mode} className={`min-h-0 flex-1 overflow-auto ${tool === mode ? '' : 'hidden'}`}>
                <FileTree
                  task={task}
                  mode={mode === 'files' ? 'all' : 'changes'}
                  selected={selectedFile}
                  onOpen={onOpenFile}
                  onRemoved={onFilesRemoved}
                />
              </div>
            ))}

          {bar.tabs.includes('search') && (
            <div className={`min-h-0 flex-1 ${tool === 'search' ? '' : 'hidden'}`}>
              <SearchPanel task={task} focusNonce={searchNonce} onOpen={onOpenFile} />
            </div>
          )}

          {tool === 'terminal' && !task.sandbox && (
            <div className="min-h-0 flex-1">
              <PanelNote icon={<IconTerminal />} title="No sandbox yet" hint="A terminal opens once the task's sandbox starts" />
            </div>
          )}
          {terminalStarted && terminals && !!task.sandbox && (
            <div className={`min-h-0 flex-1 ${tool === 'terminal' ? '' : 'hidden'}`}>
              <Suspense fallback={<Loading className="h-full" />}>
                <TerminalPanel
                  taskId={task.id}
                  visible={visible && tool === 'terminal'}
                  terminals={terminals}
                  onAdopt={onAdoptShells}
                  quiet={terminalQuiet}
                />
              </Suspense>
            </div>
          )}
        </div>
        <div className={cx('min-h-0 min-w-0 flex-1', (!tool || (listShown && !beside)) && 'hidden')}>{children}</div>
        {!tool && (
          <div className="min-w-0 flex-1">
            <PanelStart onAdd={bar.onAdd} />
          </div>
        )}
      </div>
    </div>
  )
}
