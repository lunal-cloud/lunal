import { createClerkBridge } from '@clerk/electron'
import { app, ipcMain, session, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { HOST, linkedPage, SCHEME } from './addresses.ts'
import { serveApp } from './assets.ts'
import { CHANNELS, isAppearance } from './bridge.ts'
import { browseForEditor, choice, chooseEditor, listEditors } from './editors.ts'
import { checkCopies, checkCopy, copies, keptCopies, openCopies, settleCopy, startCopies } from './files.ts'
import { setMenu } from './menu.ts'
import { allowPreviewCookies } from './previews.ts'
import { sessionToken } from './session-token.ts'
import { readyUpdate, restartToUpdate, startUpdates } from './updates.ts'
import { appWindow, isAppWindow, sendToPage, setAppearance, showWindow, state } from './window.ts'

// Sign-in happens in the user's browser and comes back as a link (Clerk's own bridge).
// Also registers the scheme the app is served from, so it runs before Electron is ready.
createClerkBridge({
  storage: sessionToken,
  renderer: { scheme: SCHEME, host: HOST, privileges: { codeCache: true } },
})

/** A link that opened the app, waiting for it to be ready. */
let pending: string | null = null
app.on('open-url', (event, link) => {
  const page = linkedPage(link)
  if (!page) return
  event.preventDefault()
  if (app.isReady()) showWindow(page)
  else pending = page
})

/** Only the app's own page is answered, not a frame in it. */
const fromPage = (event: IpcMainEvent | IpcMainInvokeEvent) => isAppWindow(event.sender) && event.senderFrame === event.sender.mainFrame
const on = (channel: string, listener: (...values: unknown[]) => void) =>
  ipcMain.on(channel, (event, ...values: unknown[]) => {
    if (fromPage(event)) listener(...values)
  })
const answer = (channel: string, answerer: (value: unknown) => unknown) =>
  ipcMain.handle(channel, (event, value: unknown) => (fromPage(event) ? answerer(value) : null))

on(CHANNELS.appearance, (value) => {
  if (isAppearance(value)) setAppearance(value)
})
on(CHANNELS.chooseEditor, chooseEditor)
on(CHANNELS.settleFile, settleCopy)
on(CHANNELS.checkFiles, (key) => void (key === undefined ? checkCopies() : checkCopy(key)))
answer(CHANNELS.editors, listEditors)
answer(CHANNELS.browseForEditor, () => browseForEditor(appWindow()!))
answer(CHANNELS.openFiles, openCopies)
answer(CHANNELS.keptFiles, keptCopies)
answer(CHANNELS.update, readyUpdate)
on(CHANNELS.restartToUpdate, restartToUpdate)

/** What pages may ask for. The desktop view syncs its clipboard and takes the keyboard; the rest is refused. */
const PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'keyboardLock'])

void app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, done) => done(PERMISSIONS.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => PERMISSIONS.has(permission))
  serveApp()
  allowPreviewCookies()
  setMenu()
  void startCopies(
    (saved) => sendToPage(CHANNELS.fileSaved, saved),
    () => showWindow(),
  )
  showWindow(pending ?? undefined)
  startUpdates()
  app.on('activate', () => showWindow())
})

// Stays in the Dock with its window closed, as Mac apps do.
app.on('window-all-closed', () => {})

/** Quitting waits for what's still being saved (the window's place, the session). The windows are closed by now. */
app.on('will-quit', (event) => {
  event.preventDefault()
  // Not `quit()` again: with no window open, that does nothing the second time.
  void Promise.allSettled([state.saved(), sessionToken.saved(), choice.saved(), copies.saved()]).then(() => app.exit())
})
