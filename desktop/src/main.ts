import { homedir } from 'node:os'
import { createClerkBridge } from '@clerk/electron'
import { app, ipcMain, session, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { HOST, linkedPage, SCHEME } from './addresses.ts'
import { serveApp } from './assets.ts'
import { CHANNELS, isAppearance } from './bridge.ts'
import { browseForEditor, choice, chooseEditor, listEditors } from './editors.ts'
import { checkCopies, checkCopy, copies, keptCopies, openCopies, settleCopy, startCopies } from './files.ts'
import { addAppImageToDesktop } from './linux.ts'
import { setMenu } from './menu.ts'
import { allowPreviewCookies } from './previews.ts'
import { sessionToken } from './session-token.ts'
import { installUpdate, readyUpdate, restartToUpdate, startUpdates } from './updates.ts'
import { appWindow, isAppWindow, sendToPage, setAppearance, showWindow, state } from './window.ts'

const mac = process.platform === 'darwin'
// Windows shows notifications under the installed app's name by this.
if (process.platform === 'win32') app.setAppUserModelId('cloud.lunal.desktop')
if (process.platform === 'linux') addAppImageToDesktop(process.env, homedir(), SCHEME)

// Sign-in happens in the user's browser and comes back as a link (Clerk's own bridge).
// Also registers the scheme the app is served from, so it runs before Electron is ready.
// Outside a Mac, a link starts Lunal again: that one hands it to the first (`second-instance`) and quits.
const { isPrimaryInstance } = createClerkBridge({
  storage: sessionToken,
  renderer: { scheme: SCHEME, host: HOST, privileges: { codeCache: true } },
})

/** The page a link among a launch's arguments opens. */
const pageIn = (args: string[]) => args.map(linkedPage).find((page) => page !== null) ?? null

/** A link that opened the app, waiting for it to be ready. */
let pending = mac ? null : pageIn(process.argv)
app.on('second-instance', (_event, args) => {
  const page = pageIn(args)
  if (app.isReady()) showWindow(page ?? undefined)
  else pending = page ?? pending
})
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
  if (!isPrimaryInstance) return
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
  void startUpdates()
  app.on('activate', () => showWindow())
})

// On a Mac it stays in the Dock with its window closed, as apps do there.
app.on('window-all-closed', () => {
  if (!mac) app.quit()
})

/** Quitting waits for what's still being saved (the window's place, the session). The windows are closed by now. */
let ending = false
app.on('will-quit', (event) => {
  event.preventDefault()
  // Installing an update quits once more.
  if (ending) return
  ending = true
  // Not `quit()` again: with no window open, that does nothing the second time.
  void Promise.allSettled([state.saved(), sessionToken.saved(), choice.saved(), copies.saved()]).then(async () => {
    await installUpdate().catch((error: unknown) => console.error('update:', error))
    app.exit()
  })
})
