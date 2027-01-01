import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname } from 'node:path'
import { app, dialog, nativeImage, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { findEditors, type Disk, type Found } from './known-editors.ts'
import { outsideEnv } from './linux.ts'
import { Store } from './store.ts'

/** The editors on this computer, and the one files open in. */

/** `chosen`: the app files open in. `other`: one the user picked that Lunal doesn't know. Both are paths. */
export const choice = new Store<{ chosen: string; other: string }>('editor.json')

const { platform } = process

const disk: Disk = {
  exists: existsSync,
  list: (folder) => {
    try {
      return readdirSync(folder)
    } catch {
      return []
    }
  },
}

/** Something that can open files: an app on a Mac, a program elsewhere. */
const isApp = (path: unknown): path is string => {
  if (typeof path !== 'string' || !existsSync(path)) return false
  if (platform === 'darwin') return path.endsWith('.app')
  if (platform === 'win32') return extname(path).toLowerCase() === '.exe'
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

const installed = (): Found[] => {
  const found = findEditors(platform, process.env, homedir(), disk)
  const { other } = choice.get()
  if (!isApp(other) || found.some(({ path }) => path === other)) return found
  return [...found, { name: basename(other, platform === 'linux' ? '' : extname(other)), path: other }]
}

/** Its icon as a data URL. Linux keeps icons apart from programs, so there are none there. */
const iconOf = async (path: string) => {
  if (platform === 'linux') return null
  try {
    // Not app.getFileIcon on a Mac: it gives apps a blank one.
    const icon =
      platform === 'darwin' ? await nativeImage.createThumbnailFromPath(path, { width: 32, height: 32 }) : await app.getFileIcon(path)
    return icon.toDataURL()
  } catch {
    return null
  }
}

/** For the page. An editor's id is its path, and only the ones listed here are ever opened. */
export const listEditors = async () => {
  const { chosen } = choice.get()
  const found = installed()
  return {
    chosen: found.some(({ path }) => path === chosen) ? chosen! : null,
    editors: await Promise.all(found.map(async ({ name, path }) => ({ id: path, name, icon: await iconOf(path) }))),
  }
}

export const chooseEditor = (id: unknown) => {
  if (typeof id === 'string' && installed().some(({ path }) => path === id)) void choice.set({ chosen: id })
}

const WHERE: Partial<Record<NodeJS.Platform, OpenDialogOptions>> = {
  darwin: { defaultPath: '/Applications', filters: [{ name: 'Apps', extensions: ['app'] }] },
  win32: { defaultPath: process.env.ProgramFiles, filters: [{ name: 'Programs', extensions: ['exe'] }] },
  linux: { defaultPath: '/usr/bin' },
}

/** Any other app, picked in a dialog. Its id, or null when none was. */
export const browseForEditor = async (window: BrowserWindow) => {
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: 'Pick the app to open files with',
    message: 'Pick the app to open files with',
    buttonLabel: 'Choose',
    properties: ['openFile'],
    ...WHERE[platform],
  })
  const [path] = filePaths
  if (!isApp(path)) return null
  await choice.set({ other: path })
  return path
}

/** Runs a command that hands the files over and ends. False when it fails. */
const run = (command: string, args: string[]) =>
  new Promise<boolean>((resolve) => execFile(command, args, { timeout: 20_000 }, (error) => resolve(!error)))

/** Starts a program that may be the editor itself, and outlives Lunal. False when it doesn't start. */
const start = (command: string, args: string[]) =>
  new Promise<boolean>((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', env: outsideEnv(process.env) })
    child.once('error', () => resolve(false))
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })

/** Opens files in an editor; a single one at a line, where the editor can. False when it couldn't. */
export const openIn = async (editor: unknown, files: string[], line?: number) => {
  const found = installed().find(({ path }) => path === editor)
  if (!found) return false
  const { path, goTo } = found
  const open = platform === 'darwin' ? run : start
  const [file] = files
  if (line && goTo && file && files.length === 1 && existsSync(goTo.command) && (await open(goTo.command, goTo.args(file, line))))
    return true
  return platform === 'darwin' ? run('/usr/bin/open', ['-a', path, ...files]) : start(path, files)
}
