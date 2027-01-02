import stringWidth from 'string-width'

/*
 * Text with terminal styles in it (SGR codes), measured, cut and wrapped by the
 * columns it takes. The screen is made of such lines. Plain ASCII, nearly all
 * of it, takes a fast path: this runs for every line on every frame.
 */

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[[0-9;]*m/g
// eslint-disable-next-line no-control-regex
const PLAIN = /^[\x20-\x7e]*$/
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|\[[0-?]*[ -/]*[@-~]?|[ -/]*[0-~]?)/g
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Text from outside (an agent, a file, a server) made safe to show: no escape codes or control characters, tabs as spaces. */
export const clean = (text: string) =>
  PLAIN.test(text) ? text : text.replace(ESCAPES, '').replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(CONTROLS, '')

/** The same, on one line. */
export const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim()

/** The last guard before the terminal: of a finished line, only text and colors get through. */
export const printable = (line: string) =>
  PLAIN.test(line)
    ? line
    : line.replace(ESCAPES, (code) => (/^\x1b\[[0-9;]*m$/.test(code) ? code : '')).replace(/[\x00-\x1a\x1c-\x1f\x7f-\x9f]/g, '')

export const strip = (text: string) => text.replace(SGR, '')

const known = new Map<string, number>()
const graphemeWidth = (char: string) => {
  let width = known.get(char)
  if (width === undefined) {
    width = stringWidth(char)
    if (known.size > 5000) known.clear()
    known.set(char, width)
  }
  return width
}

/** The columns it takes. */
export const width = (text: string) => {
  const plain = text.includes('\x1b') ? strip(text) : text
  if (PLAIN.test(plain)) return plain.length
  let total = 0
  for (const { segment } of segments.segment(plain)) total += graphemeWidth(segment)
  return total
}

export const graphemes = (text: string) => (PLAIN.test(text) ? [...text] : Array.from(segments.segment(text), ({ segment }) => segment))

/** Its pieces: a style code (no width), or a character. */
function* pieces(text: string): Generator<{ text: string; width: number; code: boolean }> {
  let at = 0
  for (const match of text.matchAll(SGR)) {
    for (const char of graphemes(text.slice(at, match.index))) yield { text: char, width: graphemeWidth(char), code: false }
    yield { text: match[0], width: 0, code: true }
    at = match.index + match[0].length
  }
  for (const char of graphemes(text.slice(at))) yield { text: char, width: graphemeWidth(char), code: false }
}

const RESET = '\x1b[0m'

/** Columns `from` to `to` of a line, in the styles they have there. A wide character cut in half becomes a space. */
export const cut = (text: string, from: number, to: number) => {
  if (PLAIN.test(text)) return text.slice(from, to)
  let out = ''
  let codes = ''
  let started = false
  let at = 0
  for (const piece of pieces(text)) {
    if (piece.code) {
      codes = piece.text === RESET || piece.text === '\x1b[m' ? '' : codes + piece.text
      if (started) out += piece.text
      continue
    }
    const end = at + piece.width
    if (at >= to) break
    if (end > from) {
      if (!started) {
        out += codes
        started = true
      }
      out += at < from || end > to ? ' '.repeat(Math.min(end, to) - Math.max(at, from)) : piece.text
    }
    at = end
  }
  return codes || out.includes('\x1b') ? out + RESET : out
}

/** At most this wide, ending in "…" when something had to go. */
export const clip = (text: string, max: number) => {
  if (max <= 0) return ''
  return width(text) <= max ? text : `${cut(text, 0, max - 1)}…`
}

/** Exactly this wide. */
export const fit = (text: string, columns: number) => {
  const clipped = clip(text, columns)
  return clipped + ' '.repeat(Math.max(0, columns - width(clipped)))
}

/** `left` and `right` at the two ends of a line; `left` gives way. */
export const between = (left: string, right: string, columns: number) => {
  const room = columns - width(right)
  return room <= 1 ? fit(left, columns) : fit(left, room) + right
}

/** Wraps at spaces (or inside a word too long for a line), each line starting in the style the last one ended in. */
export const wrap = (text: string, columns: number): string[] => {
  const max = Math.max(1, columns)
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (width(line) <= max) {
      out.push(line)
      continue
    }
    let codes = ''
    let current = ''
    let used = 0
    /** The last place to break: what's before it, and what the next line starts with. */
    let space: { before: string; codes: string; after: string; width: number } | null = null
    for (const piece of pieces(line)) {
      if (piece.code) {
        codes = piece.text === RESET || piece.text === '\x1b[m' ? '' : codes + piece.text
        current += piece.text
        if (space) space.after += piece.text
        continue
      }
      if (used + piece.width > max) {
        if (piece.text === ' ') {
          out.push(codes ? current + RESET : current)
          current = codes
          used = 0
          space = null
          continue
        }
        if (space) {
          out.push(space.codes ? space.before + RESET : space.before)
          current = space.codes + space.after
          used = space.width
        } else {
          out.push(codes ? current + RESET : current)
          current = codes
          used = 0
        }
        space = null
      }
      if (piece.text === ' ' && used > 0) space = { before: current, codes, after: '', width: 0 }
      else if (space) {
        space.after += piece.text
        space.width += piece.width
      }
      current += piece.text
      used += piece.width
    }
    out.push(current)
  }
  return out
}

/** Puts `over` on a line, starting at a column. */
export const overlay = (line: string, over: string, at: number, columns: number) => {
  const end = at + width(over)
  return cut(fit(line, columns), 0, at) + over + cut(fit(line, columns), end, columns)
}
