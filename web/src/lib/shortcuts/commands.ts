import { desktop } from '@/lib/desktop'

/**
 * The part of the app that has focus. A shortcut works in the areas its
 * command lists, so one key can do one thing in the editor and another in
 * the chat: each area's own keys come first, then ones that work everywhere.
 */
export type Area = 'chat' | 'editor' | 'terminal' | 'app'
/** The desktop app has no editor: files open in the user's own. */
export const AREAS: readonly Area[] = desktop ? ['chat', 'terminal', 'app'] : ['chat', 'editor', 'terminal', 'app']

export const AREA_LABELS: Record<Area, string> = {
  chat: 'Chat',
  editor: 'Editor',
  terminal: 'Terminal',
  app: 'Rest of the app',
}

/** Where focus is when a key is pressed. */
export interface ShortcutContext {
  area: Area
  /** In the message box. */
  composerFocus: boolean
  /** In anything that takes typing: an input, a text area, the editor, the terminal. */
  editableFocus: boolean
}

export interface CommandInfo {
  label: string
  group: CommandGroup
  /** The keys it starts with. */
  keys: readonly string[]
  /** Where its keys work. Choosing it from the command palette works anywhere. */
  areas: readonly Area[]
  /** A further condition, read when the key is pressed. */
  when?: (context: ShortcutContext) => boolean
  /** More on where or when it works, for the shortcuts page. */
  note?: string
  /** Not offered in the command palette (it only makes sense as a key). */
  hidden?: boolean
}

export const COMMAND_GROUPS = ['General', 'Navigation', 'Task', 'Panels', 'Chat', 'Editor'] as const
export type CommandGroup = (typeof COMMAND_GROUPS)[number]

const EVERYWHERE: readonly Area[] = AREAS
/** Not the editor or terminal, whose own keys (⌘K chords, Go to Symbol, Ctrl+P history …) these would take. */
const CHAT_AND_APP: readonly Area[] = ['chat', 'app']
/** Not the terminal, where Ctrl+letter keys belong to the shell. */
const NOT_TERMINAL: readonly Area[] = AREAS.filter((area) => area !== 'terminal')

/**
 * Every command a key can start, with its default keys and where they work.
 * They're a web app's: nothing a browser keeps for itself (⌘T, ⌘W, ⌘⇧[ …),
 * single keys and "g" sequences when not typing (as GitHub, Linear and Gmail
 * do), the chat apps' keys (ChatGPT, Claude, T3 Chat), and VS Code for the
 * web's in the editor. See docs/research/web-keyboard-shortcuts.md.
 *
 * The order is the shortcuts page's and the command palette's. Ids are stored
 * with the user's changes: rename one and its changed keys are lost.
 */
export const COMMANDS = {
  'commandPalette.open': { label: 'Open command palette', group: 'General', keys: ['mod+k'], areas: CHAT_AND_APP, hidden: true },
  // ⌘/ as ChatGPT, Claude and Gemini have it (the editor keeps it for comments); ? as GitHub.
  'shortcuts.open': { label: 'Keyboard shortcuts', group: 'General', keys: ['mod+/', 'shift+/'], areas: CHAT_AND_APP },
  // No key: ⌘K finds it. ⌘, is the browser's own settings.
  'settings.open': { label: 'Open settings', group: 'General', keys: [], areas: EVERYWHERE },
  // ⌘B as Claude, T3 Chat and VS Code have it; ⌘\ as Gemini.
  'sidebar.toggle': { label: 'Toggle sidebar', group: 'General', keys: ['mod+b', 'mod+\\'], areas: NOT_TERMINAL },

  // As ChatGPT, Claude and T3 Chat have it.
  'task.new': { label: 'New task', group: 'Navigation', keys: ['mod+shift+o'], areas: CHAT_AND_APP },
  'task.previous': {
    label: 'Previous task',
    group: 'Navigation',
    keys: ['alt+arrowup'],
    areas: CHAT_AND_APP,
    // ⌥↑ moves the caret in a text box on a Mac.
    when: (c) => !c.editableFocus,
  },
  'task.next': { label: 'Next task', group: 'Navigation', keys: ['alt+arrowdown'], areas: CHAT_AND_APP, when: (c) => !c.editableFocus },
  // ⌘⇧K as Gemini's "search chats" (⌘K is the command palette).
  'threads.search': { label: 'Search threads', group: 'Navigation', keys: ['mod+shift+k'], areas: CHAT_AND_APP },

  'view.chat': { label: 'Show only the chat', group: 'Task', keys: ['g c'], areas: EVERYWHERE, note: 'In a task' },
  // The panel's tools: one letter each when not typing, then the keys that work while typing too.
  'view.editor': { label: 'Show editor', group: 'Task', keys: ['e', 'g e'], areas: EVERYWHERE, note: 'In a task' },
  'view.browser': {
    label: 'Show browser',
    group: 'Task',
    keys: ['b', 'g b'],
    areas: EVERYWHERE,
    note: 'In a task',
  },
  'view.desktop': { label: 'Show desktop', group: 'Task', keys: ['d', 'g d'], areas: EVERYWHERE, note: 'In a task' },
  'file.quickOpen': { label: 'Go to file', group: 'Task', keys: ['mod+p'], areas: NOT_TERMINAL, note: 'In a task' },

  'panel.toggle': { label: 'Toggle side panel', group: 'Panels', keys: ['mod+alt+b'], areas: NOT_TERMINAL, note: 'In a task' },
  'panel.files': { label: 'Show files', group: 'Panels', keys: ['f', 'mod+shift+e'], areas: NOT_TERMINAL, note: 'In a task' },
  'panel.search': { label: 'Search files', group: 'Panels', keys: ['s', 'mod+shift+f'], areas: NOT_TERMINAL, note: 'In a task' },
  // ⌃⇧G on a Mac too, as VS Code has it: ⌘⇧G is Find Previous (the browser's, the editor's).
  'panel.changes': {
    label: desktop ? 'Show diff' : 'Show changes',
    group: 'Panels',
    keys: ['c', 'ctrl+shift+g'],
    areas: NOT_TERMINAL,
    note: 'In a task',
  },
  'terminal.toggle': { label: 'Toggle terminal', group: 'Panels', keys: ['t', 'ctrl+`'], areas: EVERYWHERE, note: 'In a task' },

  // ⇧Esc as ChatGPT and Gemini have it; / as GitHub's search. The terminal keeps Esc keys.
  'chat.focusComposer': { label: 'Focus message box', group: 'Chat', keys: ['shift+escape', '/'], areas: NOT_TERMINAL },
  // As ChatGPT and Claude have it.
  'chat.attach': { label: 'Attach files', group: 'Chat', keys: ['mod+u'], areas: CHAT_AND_APP },
  'chat.stop': {
    label: 'Stop the agent',
    group: 'Chat',
    keys: ['escape'],
    areas: ['chat'],
    when: (c) => c.composerFocus,
    note: 'In the message box, while the agent works',
  },
  // Beside ⌘⇧O (a new task).
  'chat.new': { label: 'New chat', group: 'Chat', keys: ['mod+alt+o'], areas: CHAT_AND_APP, note: 'In a task' },
  'chat.previous': { label: 'Previous chat', group: 'Chat', keys: ['['], areas: CHAT_AND_APP, note: 'In a task' },
  'chat.next': { label: 'Next chat', group: 'Chat', keys: [']'], areas: CHAT_AND_APP, note: 'In a task' },

  // Firefox keeps ⌘⇧P (a private window): F1 works there.
  'editor.commandPalette': { label: 'Editor commands', group: 'Editor', keys: ['mod+shift+p', 'f1'], areas: ['editor'] },
} satisfies Record<string, CommandInfo>

export type CommandId = keyof typeof COMMANDS

/** The built-in editor's, file tree's and browser's, which the desktop app doesn't have. */
const NOT_IN_APP: readonly string[] = [
  'view.editor',
  'view.browser',
  'file.quickOpen',
  'panel.files',
  'panel.search',
  'editor.commandPalette',
] satisfies CommandId[]

export const COMMAND_IDS = (Object.keys(COMMANDS) as CommandId[]).filter((id) => !desktop || !NOT_IN_APP.includes(id))

export const commandInfo = (id: CommandId): CommandInfo => COMMANDS[id]

export const isCommandId = (id: string): id is CommandId => Object.hasOwn(COMMANDS, id)

/** Whether two commands' keys can meet: they work in some area in common. */
export const areasOverlap = (a: CommandId, b: CommandId) => commandInfo(a).areas.some((area) => commandInfo(b).areas.includes(area))
