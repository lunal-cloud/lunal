import type { TaskLayout, TaskPanel, PanelTool, SidebarTab } from '@/lib/taskLayout'

/*
 * The task's right panel: everything but the chat, each tool in a tab of its
 * own, opened from the + after them. A task starts with none, and the panel shut.
 */

export type { PanelTool, TaskPanel }

type Saved = Pick<TaskLayout, 'view' | 'sidebar' | 'panel' | 'files' | 'pages' | 'terminals'>

export const NO_PANEL: TaskPanel = { open: false, tool: null, tabs: [] }

const isSideTab = (tool: PanelTool | null): tool is SidebarTab =>
  tool === 'files' || tool === 'search' || tool === 'changes' || tool === 'terminal'

/** The tools that list files: in a wide panel, the editor shows beside them. */
export const listsFiles = (tool: PanelTool | null) => tool === 'files' || tool === 'search' || tool === 'changes'

/** On that tool, in a new tab at the end if it has none. */
export const withTool = (panel: TaskPanel, tool: PanelTool): TaskPanel => ({
  ...panel,
  tool,
  tabs: panel.tabs.includes(tool) ? panel.tabs : [...panel.tabs, tool],
})

/** Without that tool's tab. If it was showing, the next one does, or the one before it. */
export const withoutTool = (panel: TaskPanel, tool: PanelTool): TaskPanel => {
  const index = panel.tabs.indexOf(tool)
  const tabs = panel.tabs.filter((tab) => tab !== tool)
  return { ...panel, tabs, tool: panel.tool === tool ? (tabs[index] ?? tabs[index - 1] ?? null) : panel.tool }
}

/** As it was left, on a wide screen. */
const leftPanel = (saved: Saved): TaskPanel => {
  let panel = saved.panel
  if (!panel) {
    // From before its tabs were saved: what was showing.
    const open = saved.sidebar.open || saved.view !== 'chat'
    panel = { ...NO_PANEL, open }
    if (open) panel = withTool(panel, saved.view === 'chat' ? saved.sidebar.tab : saved.view)
  }
  // Open files, pages and terminals always have their tabs, so none is out of reach.
  const tabs = [...panel.tabs]
  if (saved.files.length && !tabs.includes('editor')) tabs.push('editor')
  if (saved.pages.length && !tabs.includes('browser')) tabs.push('browser')
  if (saved.terminals && !tabs.includes('terminal')) tabs.push('terminal')
  return { ...panel, tabs, tool: panel.tool ?? tabs[0] ?? null }
}

/** The panel as it was left. On a small screen it starts shut: there it would cover the chat. */
export const openedPanel = (saved: Saved, wide: boolean): TaskPanel => {
  const panel = leftPanel(saved)
  return { ...panel, open: wide && panel.open }
}

/** What to save of it. Open or shut on a small screen isn't a choice for wide ones: `last` is kept. */
export const savedPanel = (panel: TaskPanel, wide: boolean, last: Saved | null): Pick<TaskLayout, 'view' | 'sidebar' | 'panel'> => {
  const open = wide ? panel.open : !!last && leftPanel(last).open
  const { tool, tabs } = panel
  return {
    // For a server or a page from before the tabs.
    view: open && tool && !isSideTab(tool) ? tool : 'chat',
    sidebar: { open: open && isSideTab(tool), tab: isSideTab(tool) ? tool : (tabs.findLast(isSideTab) ?? 'files') },
    panel: { open, tool, tabs },
  }
}
