/** The most an app can put on the clipboard. */
const MAX_LENGTH = 1024 * 1024

/**
 * What an app in the terminal asks to copy (vim, tmux and the like, with OSC
 * 52: `c;<base64>`). Null for what isn't that: above all a question for what's
 * on the clipboard, which nothing in a sandbox gets to read.
 */
export const copiedText = (data: string): string | null => {
  const text = /^[cps0-7]*;([A-Za-z0-9+/]+={0,2})$/.exec(data)?.[1]
  if (!text || text.length > MAX_LENGTH) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)))
  } catch {
    return null
  }
}
