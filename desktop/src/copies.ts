import { createHash } from 'node:crypto'
import { join } from 'node:path'

/*
 * A task's files are in its sandbox. One opened in an editor on this computer is a
 * copy, kept under the app's data folder as <task>/<path in the repo>, or close
 * to it: see `copyKey`.
 */

export interface Copy {
  taskId: string
  path: string
  /** Hash of the sandbox's version the copy was made from, or last saved as. Different on disk: edits the task doesn't have. */
  base: string
  /** Hash of the copy as last opened or dealt with. Different on disk: the editor saved since. */
  settled: string
  /** When it was last opened, or a save of it dealt with. */
  openedAt: number
}

/** A copy the editor saved, for the page to put in the sandbox. */
export interface SavedCopy {
  key: string
  taskId: string
  path: string
  content: string
  base: string
}

/** Larger files can't be saved to a task. */
export const MAX_COPY_BYTES = 1024 * 1024
/** Last used this long ago, a copy with nothing the task doesn't have is thrown away. */
export const KEEP_MS = 14 * 24 * 60 * 60_000

export const hashOf = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')

/** A name any system can have on disk: Windows refuses some characters, endings and words that Linux sandboxes allow. */
const diskName = (name: string) => {
  const escape = (char: string) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`
  // oxlint-disable-next-line no-control-regex
  const safe = name.replace(/[<>:"\\|?*\x00-\x1f]|[. ]$/g, escape)
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? escape(safe) + safe.slice(1) : safe
}

/** Keys that are one place on a Mac's or a PC's disk, which don't tell `Foo.ts` from `foo.ts`. */
const fold = (key: string) => key.normalize('NFC').toLowerCase()
/** One place, or one inside the other: a file can't be where a folder is. */
const clash = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

/**
 * The copy's key, also its place under `root`; null for anything that would land outside its task's folder.
 * A file whose place another copy has (the agent renamed `Foo.ts` to `foo.ts`) gets a folder of its own.
 */
export const copyKey = (taskId: unknown, path: unknown, copies: Partial<Record<string, Copy>>) => {
  if (typeof taskId !== 'string' || !/^[\w-]{1,100}$/.test(taskId)) return null
  if (typeof path !== 'string' || !path || path.length > 1000 || path.includes('\0')) return null
  if (path.split('/').some((part) => !part || part === '.' || part === '..')) return null
  const own = Object.entries(copies).find(([, copy]) => copy?.taskId === taskId && copy.path === path)
  if (own) return own[0]
  const place = path.split('/').map(diskName).join('/')
  const wanted = fold(`${taskId}/${place}`)
  const taken = Object.keys(copies).some((key) => clash(fold(key), wanted))
  return taken ? `${taskId}/~${hashOf(path).slice(0, 8)}/${place}` : `${taskId}/${place}`
}

export const copyPath = (root: string, key: string) => join(root, ...key.split('/'))

/** The folder a copy is in, as a key. */
export const folderOf = (key: string) => key.slice(0, Math.max(0, key.lastIndexOf('/')))

/**
 * What opening the task's `content` may do to the copy on disk. `replace`: it has nothing the task
 * doesn't. `unsaved`: the editor saved it and the task hasn't been given it yet. `kept`: it was, and
 * the user kept their version here only.
 */
export const copyState = (copy: Copy | undefined, onDisk: string | null, content: string): 'replace' | 'unsaved' | 'kept' => {
  if (!copy || onDisk === null || onDisk === content) return 'replace'
  const hash = hashOf(onDisk)
  if (hash !== copy.settled) return 'unsaved'
  return hash === copy.base ? 'replace' : 'kept'
}
