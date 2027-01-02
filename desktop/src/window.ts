import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, screen, shell, type Rectangle } from 'electron'
import { APP_ORIGIN, externalAddress, originOf } from './addresses.ts'
import { CHANNELS, type Appearance } from './bridge.ts'
import { attachContextMenu } from './context-menu.ts'
import { Store } from './store.ts'

interface State extends Appearance {
  bounds: Rectangle
  maximized: boolean
  /** The page that was open. */
  page: string
}
export const state = new Store<State>('window.json')

/** `pnpm dev` loads the web app's dev server instead of the bundled files. Never in a packaged app. */
const devServer = app.isPackaged ? undefined : process.env.LUNAL_DEV_SERVER
const origin = devServer ? originOf(devServer)! : APP_ORIGIN

/** A Mac's window has no title bar: its buttons sit on the page. Elsewhere it has the system's own. */
const mac = process.platform === 'darwin'

let window: BrowserWindow | null = null
/** A page that would have replaced the app (GitHub, Slack, checkout) is open in the browser instead. */
let away = false
/** Lunal is quitting: a page that dies now stays dead, since loading it again would call the quit off. */
let quitting = false
app.on('before-quit', () => (quitting = true))

const openExternally = (address: string) => {
  const target = externalAddress(address)
  if (target) void shell.openExternal(target)
}

/** Where it was, if a screen still shows that spot. */
const lastBounds = (): Partial<Rectangle> => {
  const { bounds } = state.get()
  if (!bounds) return { width: 1280, height: 820 }
  const { workArea } = screen.getDisplayMatching(bounds)
  const visible =
    bounds.x < workArea.x + workArea.width - 80 &&
    bounds.x + bounds.width > workArea.x + 80 &&
    bounds.y >= workArea.y - 10 &&
    bounds.y < workArea.y + workArea.height - 40
  return visible ? bounds : { width: bounds.width, height: bounds.height }
}

/** The window's buttons, centered on the page's top row (32 px down) at its zoom. They're 14 px tall. */
const buttonsAt = (zoom: number) => ({ x: 18, y: Math.round(32 * zoom - 7) })
/** Where they end, with room after them, in the window's own pixels. */
const BUTTONS_END = 84

/** Lines the buttons and the page up with each other: they don't zoom, and the page does. */
const placeButtons = () => {
  if (!window || !mac) return
  const zoom = window.webContents.getZoomFactor()
  window.setWindowButtonPosition(buttonsAt(zoom))
  window.webContents.send(CHANNELS.windowButtons, window.isFullScreen() ? 0 : Math.ceil(BUTTONS_END / zoom))
}

/** One step in or out, or back to actual size (0). */
export const zoomBy = (step: -1 | 0 | 1) => {
  if (!window) return
  const { webContents } = window
  webContents.setZoomLevel(step ? Math.min(3, Math.max(-2, webContents.getZoomLevel() + step * 0.5)) : 0)
  placeButtons()
}

const createWindow = (page: string) => {
  const { background, theme, maximized } = state.get()
  nativeTheme.themeSource = theme ?? 'system'
  const created = new BrowserWindow({
    ...lastBounds(),
    // Narrower, the web app turns into its phone layout.
    minWidth: 800,
    minHeight: 520,
    show: false,
    ...(mac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: buttonsAt(1) } : { autoHideMenuBar: true }),
    // An opaque window: translucency (vibrancy) keeps the GPU blending every frame.
    backgroundColor: background ?? (nativeTheme.shouldUseDarkColors ? '#0c0c0d' : '#f7f7f8'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      // Compiled code is kept from the first launch on, not after a few.
      v8CacheOptions: 'bypassHeatCheck',
    },
  })
  window = created
  if (maximized) created.maximize()
  const { webContents } = created

  created.once('ready-to-show', () => created.show())
  created.on('close', () => void state.set({ bounds: created.getNormalBounds(), maximized: created.isMaximized() }))
  // Closing the window ends its page's process, so a Mac's app waits in the Dock with almost no memory.
  created.on('closed', () => {
    if (window === created) window = null
  })
  created.on('focus', () => {
    if (!away) return
    away = false
    webContents.send(CHANNELS.returned)
  })
  created.on('enter-full-screen', placeButtons)
  created.on('leave-full-screen', placeButtons)
  // Chromium keeps the zoom from last time, and has applied it by now.
  webContents.on('did-finish-load', placeButtons)

  // Only the app itself shows in this window, which holds the session. The rest goes to the browser.
  const keepHere = (event: { preventDefault: () => void }, address: string) => {
    if (originOf(address) === origin) return
    event.preventDefault()
    away = true
    openExternally(address)
  }
  webContents.on('will-navigate', (event) => keepHere(event, event.url))
  webContents.on('will-redirect', (event) => {
    if (event.isMainFrame) keepHere(event, event.url)
  })
  webContents.setWindowOpenHandler(({ url }) => {
    openExternally(url)
    return { action: 'deny' }
  })
  webContents.on('did-navigate-in-page', (_event, address, isMainFrame) => {
    if (!isMainFrame || originOf(address) !== origin) return
    const { pathname, search } = new URL(address)
    // The pages someone works in; not a sign-in or a callback, whose address works once.
    if (/^\/(tasks|settings|environments)\b/.test(pathname)) void state.set({ page: pathname + search })
  })
  webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason !== 'clean-exit' && !quitting && !created.isDestroyed()) webContents.reload()
  })
  // Unsaved edits. A browser asks before leaving them; Electron just doesn't close, and says nothing.
  webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(created, {
      type: 'warning',
      message: 'You have unsaved changes',
      detail: 'They’ll be lost if you leave this page.',
      buttons: ['Keep Editing', 'Discard Changes'],
      defaultId: 0,
      cancelId: 0,
    })
    // Here, preventing the default is what lets it go.
    if (choice === 1) event.preventDefault()
    else quitting = false
  })
  attachContextMenu(created)

  void created.loadURL(origin + page)
}

/** Shows the window, opening it on `page` or the last one if it's closed. */
export const showWindow = (page?: string) => {
  if (!window) return createWindow(page ?? state.get().page ?? '/')
  if (window.isMinimized()) window.restore()
  window.show()
  if (page) window.webContents.send(CHANNELS.open, page)
}

/** Sends to the page. False when there's no window. */
export const sendToPage = (channel: string, value: unknown) => {
  if (!window) return false
  window.webContents.send(channel, value)
  return true
}

export const appWindow = () => window

export const isAppWindow = (contents: Electron.WebContents) => contents === window?.webContents

export const setAppearance = ({ theme, background }: Appearance) => {
  nativeTheme.themeSource = theme
  window?.setBackgroundColor(background)
  const now = state.get()
  if (now.theme !== theme || now.background !== background) void state.set({ theme, background })
}
