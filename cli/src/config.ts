import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/* What the CLI keeps on this computer: who's signed in, its own few settings, and the last lists, to open with. */

const base = (variable: string, fallback: string) =>
  process.env[variable] || (process.platform === 'win32' ? process.env.APPDATA : '') || join(homedir(), fallback)
const CONFIG = join(base('XDG_CONFIG_HOME', '.config'), 'lunal')
const CACHE = join(base('XDG_CACHE_HOME', '.cache'), 'lunal')

/** Core's address; another one for a Lunal of your own. */
export const API = (process.env.LUNAL_API_URL || 'https://api.lunal.cloud').replace(/\/+$/, '').replace(/\/api$/, '')

const read = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

/** Readable by this user only, and never half written. */
const write = (file: string, value: unknown) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const draft = `${file}.${process.pid}`
  writeFileSync(draft, JSON.stringify(value), { mode: 0o600 })
  renameSync(draft, file)
}

export interface Account {
  token: string
  /** The web app's address. */
  web: string
}
type Accounts = Record<string, Account>
const ACCOUNTS = join(CONFIG, 'auth.json')

export const savedAccount = () => read<Accounts>(ACCOUNTS)?.[API] ?? null
export const saveAccount = (account: Account | null) => {
  const { [API]: _old, ...others } = read<Accounts>(ACCOUNTS) ?? {}
  write(ACCOUNTS, account ? { ...others, [API]: account } : others)
  if (!account) rmSync(CACHE, { recursive: true, force: true })
}

export interface Prefs {
  access: 'full' | 'confirm' | 'plan'
  sounds: boolean
  mouse: boolean
  sidebar: boolean
  /** A new task's message, not sent yet. */
  draft: string
  environmentId: string | null
}
const PREFS = join(CONFIG, 'settings.json')
export const prefs: Prefs = {
  access: 'full',
  sounds: true,
  mouse: true,
  sidebar: true,
  draft: '',
  environmentId: null,
  ...read<Partial<Prefs>>(PREFS),
}
export const savePrefs = (change: Partial<Prefs>) => {
  Object.assign(prefs, change)
  try {
    write(PREFS, prefs)
  } catch {
    // A read-only home: they last until Lunal closes.
  }
}

/** The last answer for a list, shown at once while the new one loads. Lists of names and settings, never keys. */
const cacheFile = () => join(CACHE, `${new URL(API).host.replace(/\W/g, '-')}.json`)
let cached: Record<string, unknown> | null = null
let saving: ReturnType<typeof setTimeout> | null = null
export const readCache = <T>(name: string) => (cached ??= read<Record<string, unknown>>(cacheFile()) ?? {})[name] as T | undefined
const flushCache = () => {
  saving = null
  try {
    if (savedAccount()) write(cacheFile(), cached)
  } catch {
    // Only a head start.
  }
}
export const writeCache = (name: string, value: unknown) => {
  cached = { ...cached, [name]: value }
  saving ??= setTimeout(flushCache, 1000)
  saving.unref()
}
