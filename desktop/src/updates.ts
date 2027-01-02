import { spawn } from 'node:child_process'
import { app, autoUpdater, dialog, net } from 'electron'
import { CHANNELS } from './bridge.ts'
import { outsideEnv } from './linux.ts'
import { sendToPage } from './window.ts'

/** Where releases are: set when building (scripts/releases.mjs). */
declare const __RELEASES__: string

const FIRST_MS = 30_000
const EVERY_MS = 4 * 60 * 60_000
/** How long a refused start takes to show. On Windows it's then tried another way, which needs Lunal a little longer. */
const STARTING_MS = process.platform === 'win32' ? 1000 : 100

/** The version that's downloaded, and starts with the next launch. */
let ready: string | null = null
let checking = false
/** Someone asked, so they're told how it went. */
let asked = false
/** How this system looks for a new version and downloads it, and how it restarts into it. */
let look: () => void = () => {}
let restart: () => void = () => {}
/** Outside a Mac: installs the new version and starts it, when Lunal is about to end. */
let install: () => Promise<void> = async () => {}
/** This quit is the Restart button's. */
let restarting = false

export const readyUpdate = () => ready

export const restartToUpdate = () => {
  if (ready) restart()
}

/** Call last when quitting, with the windows closed and everything saved. */
export const installUpdate = async () => {
  if (restarting) await install()
}

const tell = (message: string, detail?: string) => {
  if (!asked) return
  asked = false
  void dialog.showMessageBox({ message, detail })
}

const found = () => tell('A new version is downloading', 'Lunal says when it’s ready.')
const upToDate = () => {
  checking = false
  tell('Lunal is up to date', `You have version ${app.getVersion()}.`)
}
const downloaded = (version: string) => {
  checking = false
  ready = version
  sendToPage(CHANNELS.update, ready)
}
/** Offline, an unsigned build, or an app that isn't installed: tried again next time. */
const failed = (error: unknown) => {
  checking = false
  console.error('update:', error instanceof Error ? error.message : error)
  tell(
    'Couldn’t check for updates',
    process.platform === 'darwin' ? 'Check your connection, and that Lunal is in your Applications folder.' : 'Check your connection.',
  )
}

const check = () => {
  // One that's waiting to start is enough: the next is found after it.
  if (checking || ready) return
  checking = true
  look()
}

/** From the menu bar. */
export const askForUpdate = async () => {
  if (ready) {
    const { response } = await dialog.showMessageBox({
      message: `Lunal ${ready} is ready`,
      detail: 'Restart to start using it.',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
    })
    if (response === 0) restartToUpdate()
    return
  }
  asked = true
  check()
}

/** Electron's own updater. macOS only takes a version signed by the same developer. */
const useMac = () => {
  autoUpdater.on('update-available', found)
  autoUpdater.on('update-not-available', upToDate)
  autoUpdater.on('update-downloaded', (_event, _notes, name) => downloaded(name))
  autoUpdater.on('error', failed)
  // An Intel build on Apple silicon gets the right one.
  const arch = app.runningUnderARM64Translation ? 'arm64' : process.arch
  autoUpdater.setFeedURL({ url: `${__RELEASES__}/desktop-updates/mac-${arch}.json`, serverType: 'json' })
  look = () => autoUpdater.checkForUpdates()
  restart = () => autoUpdater.quitAndInstall()
}

/** electron-builder's updater, for its Windows installer, AppImage and .deb: Electron has none for them. */
const useInstallers = async () => {
  const { autoUpdater: updater } = await import('electron-updater')
  updater.logger = null
  // A .deb asks for the user's password, so not at a quit that has nothing to do with it.
  updater.autoInstallOnAppQuit = process.platform === 'win32' || !!process.env.APPIMAGE
  updater.on('update-available', found)
  updater.on('update-not-available', upToDate)
  updater.on('update-downloaded', ({ version }) => downloaded(version))
  updater.on('error', failed)
  // Quits first: the installer ends Lunal whether or not someone chose to keep editing, and an AppImage's
  // new version gives up if it finds this one still open. A quit that was called off doesn't count later.
  let pressed = false
  app.on('before-quit', () => (restarting = pressed))
  restart = () => {
    pressed = true
    app.quit()
    pressed = false
  }
  install = async () => {
    let installed = true
    updater.once('error', () => (installed = false))
    app.releaseSingleInstanceLock()
    updater.quitAndInstall(true, true)
    // Started, as far as it knows yet.
    if (installed) await new Promise((resolve) => setTimeout(resolve, STARTING_MS))
    if (installed) return
    // Not allowed to, or no password given for a .deb: back to this version.
    updater.autoInstallOnAppQuit = false
    const { APPIMAGE } = process.env
    // `relaunch` starts it with a helper from inside the AppImage, which is gone once this one ends.
    if (APPIMAGE)
      spawn(APPIMAGE, [], { detached: true, stdio: 'ignore', env: outsideEnv(process.env) })
        .on('error', () => {})
        .unref()
    else app.relaunch()
  }
  look = async () => {
    try {
      // First which version is current, then that version's own release, where its files are.
      const response = await net.fetch(`${__RELEASES__}/desktop-updates/${process.platform === 'win32' ? 'windows' : 'linux'}.json`)
      if (!response.ok) throw new Error(`The list of versions answered ${response.status}`)
      const { version } = (await response.json()) as { version?: unknown }
      if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('The list of versions has none')
      if (version === app.getVersion()) return upToDate()
      updater.setFeedURL({ provider: 'generic', url: `${__RELEASES__}/desktop-v${version}` })
      // Null where it can't update, as in an unpacked build. Its failures are also an 'error', told once.
      const result = await updater.checkForUpdates()
      if (!result) throw new Error('This build doesn’t update itself')
      await result.downloadPromise
    } catch (error) {
      if (checking) failed(error)
    }
  }
}

/** Looks for a new version now and then, and downloads it. */
export const startUpdates = async () => {
  if (!app.isPackaged) return
  if (process.platform === 'darwin') useMac()
  else await useInstallers()
  setTimeout(check, FIRST_MS)
  setInterval(check, EVERY_MS)
}
