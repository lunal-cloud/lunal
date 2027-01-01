import { exposeClerkBridge } from '@clerk/electron/preload'
import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, type Appearance } from './bridge.ts'
import type { SavedCopy } from './copies.ts'

const listen =
  <T>(channel: string) =>
  (listener: (value: T) => void) => {
    const handler = (_event: unknown, value: T) => listener(value)
    ipcRenderer.on(channel, handler)
    return () => void ipcRenderer.off(channel, handler)
  }

exposeClerkBridge()

/** Typed for the web app in web/src/lib/desktop.ts: change both together. */
contextBridge.exposeInMainWorld('lunalDesktop', {
  platform: process.platform,
  setAppearance: (appearance: Appearance) => ipcRenderer.send(CHANNELS.appearance, appearance),
  /** A page to show, from the menu or a link. */
  onOpen: listen<string>(CHANNELS.open),
  /** Back in the app after a page it opened in the browser. */
  onReturned: listen<void>(CHANNELS.returned),
  /** Where the window's buttons end, in the page's pixels; 0 when there are none on it. */
  onWindowButtons: listen<number>(CHANNELS.windowButtons),
  /** The editors on this computer, and the one files open in. */
  editors: () => ipcRenderer.invoke(CHANNELS.editors),
  chooseEditor: (id: string) => ipcRenderer.send(CHANNELS.chooseEditor, id),
  /** Another app, picked in a dialog: its id, or null. */
  browseForEditor: () => ipcRenderer.invoke(CHANNELS.browseForEditor),
  /** Opens copies of a task's files in an editor. False when it couldn't. */
  openFiles: (input: unknown) => ipcRenderer.invoke(CHANNELS.openFiles, input),
  /** Which of these files have a version here that the user kept out of the task. */
  keptFiles: (input: unknown) => ipcRenderer.invoke(CHANNELS.keptFiles, input),
  /** The editor saved a copy. Also given what was saved before the page was there. */
  onFileSaved: (listener: (saved: SavedCopy) => void) => {
    const stop = listen<SavedCopy>(CHANNELS.fileSaved)(listener)
    ipcRenderer.send(CHANNELS.checkFiles)
    return stop
  },
  settleFile: (key: string, content: string, result: 'saved' | 'kept') => ipcRenderer.send(CHANNELS.settleFile, key, content, result),
  /** Gives a saved copy again, to retry it. */
  recheckFile: (key: string) => ipcRenderer.send(CHANNELS.checkFiles, key),
  /** A new version is downloaded. Also given when that was before the page was there. */
  onUpdateReady: (listener: (version: string) => void) => {
    const stop = listen<string>(CHANNELS.update)(listener)
    void ipcRenderer.invoke(CHANNELS.update).then((version: string | null) => version && listener(version))
    return stop
  },
  restartToUpdate: () => ipcRenderer.send(CHANNELS.restartToUpdate),
})
