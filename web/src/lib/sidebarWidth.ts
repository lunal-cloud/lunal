/** The widths of the app's sidebars on wide screens: dragged by the user, remembered per browser. */

export interface SidebarWidth {
  min: number
  initial: number
  /** Within its limits, for the window as it is now. */
  clamp: (width: number) => number
  read: () => number
  save: (width: number) => void
}

const sidebarWidth = ({ key, min, initial, max }: { key: string; min: number; initial: number; max: () => number }): SidebarWidth => {
  const clamp = (width: number) => Math.round(Math.min(Math.max(width, min), Math.max(min, max())))
  return {
    min,
    initial,
    clamp,
    read: () => {
      try {
        const saved = Number(localStorage.getItem(key))
        return saved ? clamp(saved) : initial
      } catch {
        return initial
      }
    },
    save: (width) => {
      try {
        localStorage.setItem(key, String(width))
      } catch {
        // Storage blocked: the width just doesn't persist.
      }
    },
  }
}

/** The task's right panel: about a third of the window, until dragged. The page also keeps it from squeezing the chat (TaskPage). */
export const TASK_SIDEBAR = sidebarWidth({
  key: 'task-panel-width',
  min: 360,
  initial: Math.max(400, Math.round(window.innerWidth * 0.36)),
  max: () => window.innerWidth - 360,
})
export const readSidebarWidth = TASK_SIDEBAR.read

/** The file list beside the editor in the task's panel. The panel also keeps 360px for the editor. */
export const FILE_LIST = sidebarWidth({
  key: 'task-list-width',
  min: 320,
  initial: 320,
  max: () => window.innerWidth * 0.5,
})

/** The main (and settings) sidebar. The shell also keeps it under 40% of the window as that narrows. */
export const MAIN_SIDEBAR = sidebarWidth({
  key: 'main-sidebar-width',
  min: 220,
  initial: 256,
  max: () => Math.min(480, window.innerWidth * 0.4),
})
