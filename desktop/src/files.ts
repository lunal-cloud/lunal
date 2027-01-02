import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, Notification } from 'electron'
import { copyKey, copyPath, copyState, folderOf, hashOf, KEEP_MS, MAX_COPY_BYTES, type Copy, type SavedCopy } from './copies.ts'
import { openIn } from './editors.ts'
import { Store } from './store.ts'

/*
 * Files opened in the user's own editor. The page holds the session, so it does
 * the talking to core: it hands over a file's text, and gets back what the
 * editor saves. What was saved while no page was there to take it (the window
 * was closed, Lunal had quit) is found on disk and handed over later.
 */

export const copies = new Store<Record<string, Copy>>('copies.json')
const root = () => join(app.getPath('userData'), 'copies')

/** Gives the page a saved file. False when there's no window to take it. */
let deliver: (saved: SavedCopy) => boolean = () => false
let openWindow = () => {}
/** The folders with copies in them, by key. Each is watched by itself: a whole tree can't be everywhere. */
const watchers = new Map<string, FSWatcher>()
/** Editors write a file in a few steps: its folder is looked at once they're done. */
const settling = new Map<string, NodeJS.Timeout>()
/** Copies being written here: what's on disk isn't the editor's. */
const writing = new Set<string>()
/** The version a notice was shown for, so a retry doesn't show it again. */
const noticed = new Map<string, string>()

const read = (key: string) => readFile(copyPath(root(), key), 'utf8').catch(() => null)

/** Hands the copy over if the editor saved it since it was last dealt with. */
export const checkCopy = async (key: unknown): Promise<void> => {
  const copy = typeof key === 'string' ? copies.get()[key] : undefined
  if (typeof key !== 'string' || !copy || writing.has(key)) return
  const content = await read(key)
  if (content === null || writing.has(key)) return
  // Dealt with or replaced during the read: this text may be one the user gave up.
  if (copies.get()[key] !== copy) return checkCopy(key)
  const hash = hashOf(content)
  if (hash === copy.settled) return
  if (deliver({ key, taskId: copy.taskId, path: copy.path, content, base: copy.base }) || noticed.get(key) === hash) return
  noticed.set(key, hash)
  const notice = new Notification({
    title: `Open Lunal to save ${basename(copy.path)}`,
    body: 'Your changes are on this computer. They reach the task once Lunal’s window is open.',
  })
  notice.on('click', openWindow)
  notice.show()
}

const watchFolder = (folder: string) => {
  if (watchers.has(folder)) return
  const forget = () => {
    watchers.get(folder)?.close()
    watchers.delete(folder)
  }
  try {
    const watcher = watch(copyPath(root(), folder), () => {
      clearTimeout(settling.get(folder))
      settling.set(
        folder,
        setTimeout(() => {
          settling.delete(folder)
          for (const key of Object.keys(copies.get())) if (folderOf(key) === folder) void checkCopy(key)
        }, 200),
      )
    })
    watchers.set(folder, watcher)
    watcher.on('error', forget)
  } catch {
    // The folder is gone: watched again once a copy is written to it.
  }
}

/** Everything saved while there was no page: called when one is ready. */
export const checkCopies = async () => {
  for (const key of Object.keys(copies.get())) await checkCopy(key)
}

/** A file the page wants opened, as its copy is now. Null for one that can't have a copy. */
const findCopy = async (taskId: unknown, input: unknown) => {
  const { path, content } = (input ?? {}) as Record<string, unknown>
  const key = copyKey(taskId, path, copies.get())
  if (!key || typeof content !== 'string' || Buffer.byteLength(content) > MAX_COPY_BYTES) return null
  const last = copies.get()[key]
  const onDisk = last ? await read(key) : null
  return { key, path: path as string, content, onDisk, state: copyState(last, onDisk, content) }
}

/** Writes a task's file to its copy, for an editor to open. Edits the task doesn't have stay, unless the user gave up ones they `kept`. */
const writeCopy = async (taskId: unknown, input: unknown, replaceKept: boolean) => {
  const found = await findCopy(taskId, input)
  if (!found) return null
  const { key, path, content, onDisk, state } = found
  const file = copyPath(root(), key)
  if (state === 'replace' || (state === 'kept' && replaceKept)) {
    const hash = hashOf(content)
    const last = copies.get()[key]
    writing.add(key)
    try {
      void copies.set({ [key]: { taskId: taskId as string, path, base: hash, settled: hash, openedAt: Date.now() } })
      if (onDisk !== content) {
        const folder = folderOf(key)
        // A new folder isn't the one that was watched, whatever its name.
        if (await mkdir(copyPath(root(), folder), { recursive: true, mode: 0o700 })) {
          watchers.get(folder)?.close()
          watchers.delete(folder)
        }
        await writeFile(file, content, { mode: 0o600 })
      }
    } catch (error) {
      // Half written, it would pass for an edit. Untouched (Windows: another app has it locked), it's still the last one.
      if (last && onDisk !== null && (await read(key)) === onDisk) void copies.set({ [key]: last })
      else void copies.remove(key)
      throw error
    } finally {
      writing.delete(key)
    }
  }
  watchFolder(folderOf(key))
  return { key, file, unsaved: state === 'unsaved' }
}

/** Which of these files have a version here that the user kept out of the task: opening the task's would drop it. */
export const keptCopies = async (input: unknown) => {
  const { taskId, files } = (input ?? {}) as Record<string, unknown>
  if (!Array.isArray(files)) return []
  const found = await Promise.all(files.map((file) => findCopy(taskId, file)))
  return found.flatMap((copy) => (copy?.state === 'kept' ? [copy.path] : []))
}

let lastTurn: Promise<unknown> = Promise.resolve()

/** Opens a task's files in an editor. One not saved to the task yet opens as it is, and is handed over again. */
export const openCopies = async (input: unknown) => {
  const { taskId, files, line, editor, replaceKept } = (input ?? {}) as Record<string, unknown>
  if (!Array.isArray(files)) return false
  // One after another, other calls' too: each takes its place on disk before the next looks for one.
  const turn = lastTurn
    .catch(() => {})
    .then(async () => {
      const copies = []
      for (const file of files) copies.push(await writeCopy(taskId, file, replaceKept === true))
      return copies.filter((copy) => copy !== null)
    })
  lastTurn = turn
  const written = await turn
  if (!written.length) return false
  const opened = await openIn(
    editor,
    written.map(({ file }) => file),
    typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined,
  )
  for (const { key, unsaved } of written) if (unsaved) void checkCopy(key)
  return opened
}

/**
 * What the page did with a saved copy: `saved` in the sandbox, or `kept` only here
 * (the user chose to, or it can't be saved). Anything saved since is handed over next.
 */
export const settleCopy = (key: unknown, content: unknown, result: unknown) => {
  const copy = typeof key === 'string' ? copies.get()[key] : undefined
  if (typeof key !== 'string' || !copy || typeof content !== 'string') return
  const hash = hashOf(content)
  void copies.set({ [key]: { ...copy, settled: hash, base: result === 'saved' ? hash : copy.base, openedAt: Date.now() } })
  void checkCopy(key)
}

const dropOldCopies = async () => {
  for (const [key, copy] of Object.entries(copies.get())) {
    if (!copy || Date.now() - copy.openedAt < KEEP_MS) continue
    const content = await read(key)
    const hash = content === null ? null : hashOf(content)
    // Edits the task doesn't have stay, whether it's still to be given them or the user kept them only here.
    if (hash !== null && (hash !== copy.settled || hash !== copy.base)) continue
    await rm(copyPath(root(), key), { force: true })
    void copies.remove(key)
    // Its folders too, once empty: the task may have a file by that name later.
    try {
      for (let folder = folderOf(key); folder; folder = folderOf(folder)) await rmdir(copyPath(root(), folder))
    } catch {
      // Not empty.
    }
  }
}

/** Call once Electron is ready. */
export const startCopies = async (give: typeof deliver, show: () => void) => {
  deliver = give
  openWindow = show
  // Takes a turn too: a file opened right at launch isn't dropped as an old one.
  lastTurn = dropOldCopies()
  await lastTurn
  for (const key of Object.keys(copies.get())) watchFolder(folderOf(key))
}
