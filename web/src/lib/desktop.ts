/** An editor on this computer. */
export interface Editor {
  id: string
  name: string
  /** A picture of its icon, as a data URL. */
  icon: string | null
}

/** A copy of a task's file that the user's editor saved. */
export interface SavedFile {
  key: string
  taskId: string
  path: string
  content: string
  /** SHA-256 (hex) of the task's version it was made from. */
  base: string
}

/** What the desktop app's preload script offers (desktop/src/preload.ts): change both together. */
export interface Desktop {
  /** The system it runs on, as Node names it: 'darwin' is a Mac. */
  platform: string
  /** Matches the window, its menus and the next launch's first frame to the app's theme. `background`: `rgb(r, g, b)`. */
  setAppearance: (appearance: { theme: 'light' | 'dark' | 'system'; background: string }) => void
  /** A page to show, from the menu bar or a link. */
  onOpen: (listener: (path: string) => void) => () => void
  /** Back from a page that opened in the browser (GitHub, Slack, checkout). */
  onReturned: (listener: () => void) => () => void
  /** Where the window's buttons end, from the page's left, in its own pixels at its zoom (on a Mac). 0 in full screen: there are none. */
  onWindowButtons: (listener: (end: number) => void) => () => void
  /** The editors on this computer, and the one files open in (none until it's picked). */
  editors: () => Promise<{ editors: Editor[]; chosen: string | null }>
  chooseEditor: (id: string) => void
  /** Another app, picked in a dialog: its id, or null. */
  browseForEditor: () => Promise<string | null>
  /** Opens copies of a task's files in an editor, at `line` when it's just one. False when it couldn't. */
  openFiles: (input: {
    taskId: string
    files: { path: string; content: string }[]
    line?: number
    editor: string
    /** Opens the task's version of the files in `keptFiles` too, dropping the user's. */
    replaceKept: boolean
  }) => Promise<boolean>
  /** The paths of the files that have a version here the user kept out of the task. */
  keptFiles: (input: { taskId: string; files: { path: string; content: string }[] }) => Promise<string[]>
  /** The editor saved a copy. Also given, on subscribing, what was saved while the page wasn't there. */
  onFileSaved: (listener: (file: SavedFile) => void) => () => void
  /** That version is `saved` in the task, or `kept` only here. Without it, it's given again next time. */
  settleFile: (key: string, content: string, result: 'saved' | 'kept') => void
  /** Gives the copy again if it still isn't settled. */
  recheckFile: (key: string) => void
  /** A new version is downloaded, and starts with the next launch. Also given, on subscribing, when it already was. */
  onUpdateReady: (listener: (version: string) => void) => () => void
  restartToUpdate: () => void
}

/** Null in a browser. */
export const desktop: Desktop | null = (globalThis as { lunalDesktop?: Desktop }).lunalDesktop ?? null

/** What to call the computer it runs on. */
export const computer = desktop?.platform === 'darwin' ? 'Mac' : 'computer'

// A Mac's window has no title bar: its buttons sit on the page, which leaves room for them (`window-buttons:`
// in index.css). In full screen they're gone.
if (desktop?.platform === 'darwin') {
  const { classList, style } = document.documentElement
  const place = (end: number) => {
    classList.toggle('window-buttons', end > 0)
    style.setProperty('--window-buttons', `${end}px`)
  }
  classList.add('page-titlebar')
  place(84)
  desktop.onWindowButtons(place)
}
