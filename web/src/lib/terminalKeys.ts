const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * ⌘F; Ctrl+F where there's no ⌘, but not in a full-screen app, which has its
 * own use for that (a page down in vim).
 */
export const isFind = (event: KeyboardEvent, fullScreen: boolean) =>
  event.type === 'keydown' &&
  event.key.toLowerCase() === 'f' &&
  !event.shiftKey &&
  !event.altKey &&
  (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey && !fullScreen)

/**
 * Text-editing shortcuts people expect, as the keys a shell understands.
 * xterm.js leaves these out: on a Mac, Cmd+←/→ send nothing and
 * Cmd+Backspace deletes one character. Option+←/→ and Option+Backspace
 * already send the shell's word keys, so they aren't here.
 */
export const shortcutFor = (event: KeyboardEvent): string | null => {
  if (event.type !== 'keydown' || event.shiftKey) return null

  if (isMac) {
    if (event.metaKey && !event.altKey && !event.ctrlKey) {
      if (event.key === 'Backspace') return '\x15' // delete to the start of the line (Ctrl+U)
      if (event.key === 'Delete') return '\x0b' // delete to the end (Ctrl+K)
      if (event.key === 'ArrowLeft') return '\x01' // start of the line (Ctrl+A)
      if (event.key === 'ArrowRight') return '\x05' // end of the line (Ctrl+E)
    }
    // Fn+Option+Backspace: delete the next word (Alt+D).
    if (event.altKey && !event.metaKey && !event.ctrlKey && event.key === 'Delete') return '\x1bd'
    return null
  }

  if (event.ctrlKey && !event.altKey && !event.metaKey) {
    if (event.key === 'Backspace') return '\x17' // delete the previous word (Ctrl+W)
    if (event.key === 'Delete') return '\x1bd' // delete the next word (Alt+D)
  }
  return null
}
