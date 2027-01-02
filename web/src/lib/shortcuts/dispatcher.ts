import { useEffect, useRef } from 'react'
import { COMMAND_IDS, commandInfo, type Area, type CommandId, type ShortcutContext } from '@/lib/shortcuts/commands'
import { hasCommandModifier, matchesShortcut, typesText, type Shortcut } from '@/lib/shortcuts/keys'
import { allBindings, type Binding } from '@/lib/shortcuts/store'

/*
 * One keydown listener for the whole app. Parts of the page say which
 * commands they can run (`useCommands`); a key runs the command bound to it,
 * from the part that registered last.
 *
 * Each command works in some areas (the chat, the editor, the terminal, the
 * rest of the app): a key runs the command for the focused area, and one
 * kept to fewer areas comes before one that works everywhere (store.ts).
 *
 * Keys with ⌘, Ctrl or Option are heard first (the capture phase), ahead of
 * the editor and terminal, which keep keys they know. Plain keys (Escape, "/")
 * are heard last, so a focused menu or list that handles them comes first.
 */

/** Runs a command. `event` is null when it's chosen from the command palette. Return false to pass the key on. */
export type CommandHandler = (event: KeyboardEvent | null) => boolean | void

export type CommandHandlers = Partial<Record<CommandId, CommandHandler>>

interface Scope {
  handlers: () => CommandHandlers
}

/**
 * Kept on the window, not in this module: in development a hot update loads
 * this file again, and a second copy would start its own empty list and add a
 * second listener (the command palette then saw no commands).
 */
interface Registry {
  scopes: Scope[]
  /** This file's newest `dispatch`, which the one listener calls. */
  dispatch: (event: KeyboardEvent, phase: 'capture' | 'bubble') => void
  listening: boolean
  /** Set while the shortcuts page is open: keys are shown there, not run. */
  preview?: ((hits: readonly Binding[]) => void) | null
}
const registry: Registry = ((globalThis as { __lunalShortcuts?: Registry }).__lunalShortcuts ??= {
  scopes: [],
  dispatch: () => {},
  listening: false,
})
const scopes = registry.scopes

/**
 * The area that has focus. The terminal and Monaco are found by their own
 * classes; the chat and the editor's surroundings (its tabs, its menus) by
 * `data-shortcut-area` on their containers. Anything else is the app.
 */
const areaOf = (element: Element | null): Area => {
  if (!element) return 'app'
  if (element.closest('.xterm')) return 'terminal'
  if (element.closest('.monaco-editor')) return 'editor'
  const marked = element.closest('[data-shortcut-area], [data-composer]')
  if (!marked) return 'app'
  if (marked.hasAttribute('data-composer')) return 'chat'
  const area = marked.getAttribute('data-shortcut-area')
  return area === 'chat' || area === 'editor' || area === 'terminal' ? area : 'app'
}

/** Where focus is, for the commands' areas and `when`. */
export const readContext = (target: EventTarget | null = document.activeElement): ShortcutContext => {
  const element = target instanceof Element ? target : null
  const area = areaOf(element)
  const editableFocus =
    area === 'terminal' ||
    !!element?.closest('.monaco-editor') ||
    (element instanceof HTMLElement &&
      (element.isContentEditable ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement ||
        (element instanceof HTMLInputElement &&
          !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color'].includes(element.type))))
  return {
    area,
    composerFocus: !!element?.closest('[data-composer]'),
    editableFocus,
  }
}

/** The newest handler for a command, if any part of the page has one. */
export const handlerFor = (command: CommandId): CommandHandler | undefined => {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const handler = scopes[index]!.handlers()[command]
    if (handler) return handler
  }
  return undefined
}

/** The commands some part of the page can run now. */
export const availableCommands = (): CommandId[] => COMMAND_IDS.filter((id) => handlerFor(id))

/** Runs a command as if chosen (the command palette, a menu). */
export const runCommand = (command: CommandId) => handlerFor(command)?.(null)

/** While a dialog is open, or a shortcut is being recorded, keys stay theirs. */
const keysBelongElsewhere = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('[data-keybinding-capture], [role="alertdialog"], [role="dialog"][aria-modal="true"]')

/** The first key of a sequence ("g" of "g c") while its second is awaited. */
let pending: { bindings: Binding[]; until: number } | null = null
/** How long the second key of a sequence may take. */
const SEQUENCE_MS = 1500

const LONE_MODIFIERS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock'])

const dispatch = (event: KeyboardEvent, phase: 'capture' | 'bubble') => {
  if (event.isComposing || event.keyCode === 229 || event.repeat || LONE_MODIFIERS.has(event.key)) return
  if ((phase === 'capture') !== hasCommandModifier(event)) return
  if (phase === 'bubble' && event.defaultPrevented) return
  if (keysBelongElsewhere(event.target) || keysBelongElsewhere(document.activeElement)) return

  if (registry.preview) return previewKey(event, registry.preview)

  let context: ShortcutContext | undefined
  /** The command's handler, if it can run on this key here. */
  const ready = (binding: Binding, chord: Shortcut) => {
    const handler = handlerFor(binding.command)
    if (!handler) return undefined
    context ??= readContext(event.target)
    // A key that types something ("c", "/", Shift+A) is text while typing, whatever it's bound to.
    if (context.editableFocus && typesText(chord)) return undefined
    const info = commandInfo(binding.command)
    if (!info.areas.includes(context.area)) return undefined
    return !info.when || info.when(context) ? handler : undefined
  }
  const consume = () => {
    event.preventDefault()
    event.stopPropagation()
  }
  const run = (binding: Binding, chord: Shortcut) => {
    const handler = ready(binding, chord)
    if (!handler || handler(event) === false) return false
    consume()
    return true
  }

  // The second key of a sequence: one that doesn't finish it is heard as itself.
  const waiting = pending && Date.now() < pending.until ? pending.bindings : null
  pending = null
  if (waiting?.some((binding) => matchesShortcut(binding.chords[1]!, event) && run(binding, binding.chords[1]!))) return

  const bindings = allBindings()
  for (const binding of bindings) {
    if (binding.chords.length === 1 && matchesShortcut(binding.chords[0]!, event) && run(binding, binding.chords[0]!)) return
  }
  const starts = bindings.filter(
    (binding) => binding.chords.length === 2 && matchesShortcut(binding.chords[0]!, event) && ready(binding, binding.chords[0]!),
  )
  if (starts.length) {
    pending = { bindings: starts, until: Date.now() + SEQUENCE_MS }
    consume()
  }
}

/** On the shortcuts page: a key shows which shortcuts it is, whatever the area, and runs nothing. */
const previewKey = (event: KeyboardEvent, show: (hits: readonly Binding[]) => void) => {
  const context = readContext(event.target)
  // Typing in the search box is typing.
  const usable = (chord: Shortcut) => !(context.editableFocus && typesText(chord))
  const consume = () => {
    event.preventDefault()
    event.stopPropagation()
  }
  const waiting = pending && Date.now() < pending.until ? pending.bindings : null
  pending = null
  const finished = waiting?.filter((binding) => matchesShortcut(binding.chords[1]!, event)) ?? []
  if (finished.length) return (consume(), show(finished))

  const bindings = allBindings()
  const hits = bindings.filter(
    (binding) => binding.chords.length === 1 && matchesShortcut(binding.chords[0]!, event) && usable(binding.chords[0]!),
  )
  if (hits.length) return (consume(), show(hits))
  const starts = bindings.filter(
    (binding) => binding.chords.length === 2 && matchesShortcut(binding.chords[0]!, event) && usable(binding.chords[0]!),
  )
  if (starts.length) {
    pending = { bindings: starts, until: Date.now() + SEQUENCE_MS }
    consume()
  }
}

registry.dispatch = dispatch

const listen = () => {
  if (registry.listening || typeof window === 'undefined') return
  registry.listening = true
  window.addEventListener('keydown', (event) => registry.dispatch(event, 'capture'), true)
  window.addEventListener('keydown', (event) => registry.dispatch(event, 'bubble'))
}

/** Lets this part of the page run these commands while it's mounted. The newest handlers are used each time. */
export const useCommands = (handlers: CommandHandlers) => {
  const ref = useRef(handlers)
  useEffect(() => {
    ref.current = handlers
  })
  useEffect(() => {
    listen()
    const scope: Scope = { handlers: () => ref.current }
    scopes.push(scope)
    return () => {
      const index = scopes.lastIndexOf(scope)
      if (index !== -1) scopes.splice(index, 1)
    }
  }, [])
}

/** While mounted, pressed shortcuts are passed to `show` instead of run (the shortcuts page). */
export const usePreviewKeys = (show: (hits: readonly Binding[]) => void) => {
  const ref = useRef(show)
  useEffect(() => {
    ref.current = show
  })
  useEffect(() => {
    listen()
    const preview = (hits: readonly Binding[]) => ref.current(hits)
    registry.preview = preview
    return () => {
      if (registry.preview === preview) registry.preview = null
    }
  }, [])
}
