import { useSyncExternalStore } from 'react'
import { areasOverlap, COMMAND_IDS, COMMANDS, isCommandId, type CommandId } from '@/lib/shortcuts/commands'
import { formatShortcut, normalizeShortcut, parseSequence, typesText, type Shortcut } from '@/lib/shortcuts/keys'

/*
 * The keys each command has: its defaults, or what the user set instead.
 * The user's changes live in their settings on the server (so every browser
 * gets them) and a copy in this browser, so they work before settings load.
 */

/** Command id → its keys, for commands the user changed. An empty list: no keys. */
export type KeybindingOverrides = Partial<Record<CommandId, string[]>>

const CACHE_KEY = 'keybindings'

const clean = (value: unknown): KeybindingOverrides => {
  if (!value || typeof value !== 'object') return {}
  const overrides: KeybindingOverrides = {}
  for (const [id, keys] of Object.entries(value)) {
    // Commands since removed, and keys that name none, are left out.
    if (isCommandId(id) && Array.isArray(keys)) overrides[id] = keys.filter((key) => typeof key === 'string' && parseSequence(key))
  }
  return overrides
}

const readCache = (): KeybindingOverrides => {
  try {
    return clean(JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}'))
  } catch {
    return {}
  }
}

let overrides: KeybindingOverrides = readCache()
let version = 0
const listeners = new Set<() => void>()

/** Takes the user's changes (from settings, or as they're made). */
export const setKeybindingOverrides = (next: unknown) => {
  const cleaned = clean(next)
  if (JSON.stringify(cleaned) === JSON.stringify(overrides)) return
  overrides = cleaned
  bindings = null
  version += 1
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cleaned))
  } catch {
    // Storage blocked: they still come with settings.
  }
  for (const listener of listeners) listener()
}

export const getKeybindingOverrides = () => overrides

/** A command's keys as they are now. */
export const keysFor = (id: CommandId): readonly string[] => overrides[id] ?? COMMANDS[id].keys

export const isCustomized = (id: CommandId) => overrides[id] !== undefined

export interface Binding {
  command: CommandId
  /** As written: "mod+k", "g c". */
  key: string
  /** The key, or the two keys of a sequence. */
  chords: Shortcut[]
  /** Set by the user: wins over a default on the same keys. */
  custom: boolean
}

let bindings: Binding[] | null = null

/** Every key of every command: the user's first, then those kept to fewer areas (an area's own before everywhere). */
export const allBindings = (): readonly Binding[] => {
  if (bindings) return bindings
  const list: Binding[] = []
  for (const command of COMMAND_IDS) {
    for (const key of keysFor(command)) {
      const chords = parseSequence(key)
      if (chords) list.push({ command, key, chords, custom: isCustomized(command) })
    }
  }
  bindings = list.sort((a, b) => Number(b.custom) - Number(a.custom) || COMMANDS[a.command].areas.length - COMMANDS[b.command].areas.length)
  return bindings
}

/**
 * The other commands on the same keys, or in the way of them (a key that
 * starts a sequence, "g" and "g c", leaves the sequence unreachable), in an
 * area both work in. The same key in the chat and in the editor is no clash.
 */
export const commandsUsing = (key: string, except?: CommandId): CommandId[] =>
  COMMAND_IDS.filter((id) => id !== except && (!except || areasOverlap(id, except)) && keysFor(id).some((other) => keysClash(key, other)))

/** Whether two shortcuts are the same keys, or one starts the other. */
export const keysClash = (a: string, b: string) => {
  const [x, y] = [normalizeShortcut(a), normalizeShortcut(b)]
  return !!x && !!y && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `))
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Redraws when any command's keys change. */
export const useKeybindingsVersion = () => useSyncExternalStore(subscribe, () => version)

/** A command's keys, kept current. */
export const useKeys = (id: CommandId) => {
  useKeybindingsVersion()
  return keysFor(id)
}

/**
 * A command's first key as text, for a tooltip ("⌘B"), kept current; undefined with none.
 * `typing`: the first that works while typing too, for where you'd be (the editor).
 */
export const useShortcutHint = (id: CommandId, { typing = false } = {}) => {
  const keys = useKeys(id)
  const key = typing ? keys.find((one) => !parseSequence(one)?.some(typesText)) : keys[0]
  return key ? formatShortcut(key) : undefined
}
