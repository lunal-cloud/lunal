import type { ReactNode } from 'react'
import {
  IconAdd,
  IconBranch,
  IconCode,
  IconDesktop,
  IconFolder,
  IconExpand,
  IconContract,
  IconGlobe,
  IconPanelRightClose,
  IconSearch,
  IconTerminal,
} from '@/icons'
import { Favicon, FileTabs, HeaderTab, TabStrip } from '@/components/tasks/WorkTabs'
import { IconButton } from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import Menu, { MenuItem } from '@/components/ui/Menu'
import { desktop } from '@/lib/desktop'
import { formatShortcut, shortcutChords } from '@/lib/shortcuts/keys'
import { useKeys, useShortcutHint } from '@/lib/shortcuts/store'
import type { EditorTabs } from '@/hooks/useEditorTabs'
import type { SavedPage, SavedTerminals } from '@/lib/taskLayout'
import type { PanelTool } from '@/lib/taskPanel'
import { useTerminalTitle } from '@/lib/terminalTabs'

/** What the panel can open, in the + menu's order. The desktop app leaves files and pages to the user's own apps. */
const TOOLS: { tool: PanelTool; label: string; icon: ReactNode }[] = [
  { tool: 'files', label: 'Files', icon: <IconFolder /> },
  { tool: 'search', label: 'Search', icon: <IconSearch /> },
  { tool: 'changes', label: desktop ? 'Diff' : 'Changes', icon: <IconBranch /> },
  { tool: 'editor', label: 'Editor', icon: <IconCode /> },
  { tool: 'browser', label: 'Browser', icon: <IconGlobe /> },
  { tool: 'desktop', label: 'Desktop', icon: <IconDesktop /> },
  { tool: 'terminal', label: 'Terminal', icon: <IconTerminal /> },
]
const SHOWN = TOOLS.filter(({ tool }) => !desktop || tool === 'changes' || tool === 'desktop' || tool === 'terminal')

const usePanelKeys = (): Record<PanelTool, string | undefined> => ({
  files: useKeys('panel.files')[0],
  search: useKeys('panel.search')[0],
  changes: useKeys('panel.changes')[0],
  editor: useKeys('view.editor')[0],
  browser: useKeys('view.browser')[0],
  desktop: useKeys('view.desktop')[0],
  terminal: useKeys('terminal.toggle')[0],
})

export interface PanelTabsState {
  tabs: PanelTool[]
  tool: PanelTool | null
  /** It has the whole page, without the chat. */
  full: boolean
  onFullChange: (full: boolean) => void
  /** Leaves room at its left for the button that shows the app's sidebar. */
  indent: boolean
  /** The browser's pages, the editor's files and the terminals: each a tab of its own, where their tool's would be. */
  pages: SavedPage[]
  activePage: string | null
  files: EditorTabs
  terminals: SavedTerminals | null
  onSelect: (tool: PanelTool) => void
  onSelectPage: (id: string) => void
  onSelectFile: (target: string) => void
  onSelectTerminal: (id: number) => void
  onCloseTool: (tool: PanelTool) => void
  onClosePage: (id: string) => void
  onCloseFile: (target: string) => void
  onCloseTerminal: (id: number) => void
  /** Picked from the + menu: its tab, or for the browser and terminal a new one. */
  onAdd: (tool: PanelTool) => void
}

/** The panel's header: what's open in it as tabs, the + to open more, then at the right `children` and the button that shuts it. */
export function PanelBar({ state, onClose, children }: { state: PanelTabsState; onClose: () => void; children: ReactNode }) {
  const keys = usePanelKeys()
  const closeHint = useShortcutHint('panel.toggle')
  const { tabs, tool, pages, activePage, files, terminals } = state
  const selected =
    tool === 'browser' ? activePage : tool === 'editor' ? files.active : tool === 'terminal' ? `${terminals?.activeId}` : tool
  return (
    <div
      data-titlebar
      className={cx(
        '@container flex h-11 shrink-0 items-center gap-1 px-2 pt-1',
        state.indent && 'lg:pl-12 lg:window-buttons:pl-[calc(var(--window-buttons)+32px)]',
      )}
    >
      <TabStrip
        label="Panel"
        selected={selected}
        add={
          <Menu
            align="start"
            width="w-36"
            small
            className="shrink-0"
            trigger={(props) => (
              <IconButton {...props} label="Open in the panel" size="xs">
                <IconAdd />
              </IconButton>
            )}
          >
            {SHOWN.map((item) => (
              <MenuItem
                key={item.tool}
                icon={item.icon}
                hint={keys[item.tool] && formatShortcut(keys[item.tool]!)}
                letter={keys[item.tool]?.length === 1 ? keys[item.tool] : undefined}
                onSelect={() => state.onAdd(item.tool)}
              >
                {item.label}
              </MenuItem>
            ))}
          </Menu>
        }
      >
        {tabs.map((open) => {
          if (open === 'browser')
            return pages.map((page) => (
              <HeaderTab
                key={page.id}
                active={tool === 'browser' && page.id === activePage}
                label={page.label}
                title={page.label}
                icon={<Favicon src={page.icon} />}
                onSelect={() => state.onSelectPage(page.id)}
                onClose={() => state.onClosePage(page.id)}
              />
            ))
          if (open === 'editor' && files.tabs.length)
            return (
              <FileTabs key={open} tabs={files} showing={tool === 'editor'} onSelect={state.onSelectFile} onClose={state.onCloseFile} />
            )
          if (open === 'terminal')
            return terminals?.tabs.map((tab) => (
              <TerminalTab
                key={tab.sid}
                tab={tab}
                active={tool === 'terminal' && tab.id === terminals.activeId}
                onSelect={() => state.onSelectTerminal(tab.id)}
                onClose={() => state.onCloseTerminal(tab.id)}
              />
            ))
          const item = TOOLS.find((known) => known.tool === open)!
          return (
            <HeaderTab
              key={open}
              active={tool === open}
              label={item.label}
              title={item.label}
              icon={item.icon}
              onSelect={() => state.onSelect(open)}
              onClose={() => state.onCloseTool(open)}
            />
          )
        })}
      </TabStrip>
      <span className="flex-1" />
      {/* Close together: 28px each, with nothing between. */}
      <div className="mr-0.5 flex shrink-0 items-center [&>.btn-icon]:[--h:28px]">
        {/* On a phone it always has the whole screen. */}
        <IconButton
          label={state.full ? 'Exit full screen' : 'Full screen'}
          onClick={() => state.onFullChange(!state.full)}
          className="hidden shrink-0 sm:inline-flex"
        >
          {state.full ? <IconContract /> : <IconExpand />}
        </IconButton>
        {children}
        {/* Where the task header's button that opened it was. */}
        <IconButton label="Close panel (terminals keep running)" shortcut={closeHint} onClick={onClose} className="shrink-0">
          <IconPanelRightClose />
        </IconButton>
      </div>
    </div>
  )
}

/** Named by what its shell says it's doing. */
function TerminalTab({
  tab,
  ...rest
}: {
  tab: SavedTerminals['tabs'][number]
  active: boolean
  onSelect: () => void
  onClose: () => void
}) {
  const name = useTerminalTitle(tab.sid) || `Terminal ${tab.number}`
  return <HeaderTab {...rest} label={name} title={name} icon={<IconTerminal />} />
}

/** The panel with nothing open: the + menu's list, in its middle. */
export function PanelStart({ onAdd }: { onAdd: (tool: PanelTool) => void }) {
  const keys = usePanelKeys()
  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto px-6 select-none">
      <PanelList rows={SHOWN.map(({ tool, label, icon }) => ({ label, icon, shortcut: keys[tool], onSelect: () => onAdd(tool) }))} />
    </div>
  )
}

/** What an empty panel (or an empty editor) offers: an icon, a name and its shortcut, a row each. */
export function PanelList({ rows }: { rows: { label: string; icon: ReactNode; shortcut?: string; onSelect: () => void }[] }) {
  return (
    <ul className="flex w-64 max-w-full flex-col">
      {rows.map(({ label, icon, shortcut, onSelect }) => (
        <li key={label}>
          <button
            type="button"
            onClick={onSelect}
            className="flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2 text-[13px] font-medium text-fg-muted transition-colors duration-150 hover:bg-wash hover:text-foreground touch:h-11 [&>svg]:size-4 [&>svg]:text-fg-subtle [&>svg]:transition-colors hover:[&>svg]:text-foreground"
          >
            {icon}
            {label}
            {shortcut && <KeySquares shortcut={shortcut} />}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** A shortcut with each key in a square of its own (a wider box for a word, like Ctrl). */
function KeySquares({ shortcut }: { shortcut: string }) {
  return (
    <kbd className="ml-auto flex items-center gap-1 font-sans touch:hidden">
      {shortcutChords(shortcut)
        .flat()
        .map((key, index) => (
          <span
            key={index}
            className="flex h-5 min-w-5 items-center justify-center rounded-[4px] bg-wash-strong px-1 text-[11px] leading-none font-medium text-fg-muted"
          >
            {key}
          </span>
        ))}
    </kbd>
  )
}
