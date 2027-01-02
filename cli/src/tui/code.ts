import { addedRow, blue, dim, green, pink, purple, red, removedRow, yellow } from './style.js'
import { clean, clip, fit, width } from './text.js'

/* Code with a little color: strings, comments, numbers and keywords, near enough in any language. */

const WORDS = new Set(
  'abstract as async await break case catch class const continue def default defer del do elif else end enum except export extends extern final finally fn for from func function go if impl implements import in instanceof interface is lambda let loop match mod module mut namespace new not or and package pass private protected pub public raise readonly ref return self select static struct super switch then this throw trait try type typeof union unless unsafe until use using var virtual void when where while with yield true false null None nil undefined True False'.split(
    ' ',
  ),
)
const HASH = /^(py|rb|sh|bash|zsh|ya?ml|toml|dockerfile|makefile|r|pl|ex|exs|conf|ini|env|gitignore|tf|nix)$/
const DASHES = /^(sql|lua|hs|elm)$/
const PROSE = /^(md|mdx|markdown|txt|text|csv|log|)$/

export const languageOf = (path: string) => {
  const name = path.split('/').pop()!.toLowerCase()
  return name.startsWith('.env') ? 'env' : name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
}

const patterns = new Map<string, RegExp>()
const patternFor = (language: string) => {
  let pattern = patterns.get(language)
  if (!pattern) {
    const comment = HASH.test(language)
      ? '#.*'
      : DASHES.test(language)
        ? '--.*'
        : '//.*|/\\*.*?(?:\\*/|$)|^\\s*\\*(?: .*|/)?$|<!--.*?(?:-->|$)'
    pattern = new RegExp(
      `(${comment})|("(?:[^"\\\\]|\\\\.)*"?|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`?)|\\b(\\d[\\d._a-fA-Fx]*)\\b|([A-Za-z_$][\\w$]*)(\\s*\\()?`,
      'g',
    )
    patterns.set(language, pattern)
  }
  return pattern
}

/** One line of code, colored. */
export const highlight = (line: string, language: string) => {
  // Far too long a line is data or minified: not worth reading through.
  if (PROSE.test(language) || line.length > 2000) return line
  return line.replace(patternFor(language), (all, comment?: string, string?: string, number?: string, word?: string, call?: string) => {
    if (comment) return dim(comment)
    if (string) return green(string)
    if (number) return yellow(number)
    if (word && WORDS.has(word)) return purple(word) + (call ?? '')
    return call ? blue(word!) + call : all
  })
}

export interface DiffLine {
  kind: 'add' | 'remove' | 'same' | 'gap'
  text: string
  /** Its number in the new file (the old one's, for a removed line). */
  line?: number
}

/** A unified diff as lines. */
export const parseDiff = (diff: string): DiffLine[] => {
  const out: DiffLine[] = []
  let before = 0
  let after = 0
  let inHunk = false
  for (const line of diff.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      if (inHunk) out.push({ kind: 'gap', text: hunk[3]!.trim() })
      inHunk = true
    } else if (!inHunk || line.startsWith('\\')) continue
    else if (line.startsWith('+')) out.push({ kind: 'add', text: line.slice(1), line: after++ })
    else if (line.startsWith('-')) out.push({ kind: 'remove', text: line.slice(1), line: before++ })
    else if (line.startsWith('diff --git')) inHunk = false
    else if (line || after) {
      out.push({ kind: 'same', text: line.slice(1), line: after++ })
      before++
    }
  }
  while (out.at(-1)?.kind === 'same' && !out.at(-1)!.text) out.pop()
  return out
}

/** Past this, lines are matched whole-block: an exact diff of two huge files isn't worth the wait. */
const MAX_CELLS = 4_000_000

/** What changed between two texts, with a few lines around each change. */
export const diffTexts = (before: string, after: string, context = 3): DiffLine[] => {
  const split = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : [])
  const a = split(before)
  const b = split(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const all: DiffLine[] = a.slice(0, start).map((text, i) => ({ kind: 'same', text, line: i + 1 }))
  const rows = endA - start
  const columns = endB - start
  if (rows * columns > MAX_CELLS) {
    for (let i = start; i < endA; i++) all.push({ kind: 'remove', text: a[i]!, line: i + 1 })
    for (let j = start; j < endB; j++) all.push({ kind: 'add', text: b[j]!, line: j + 1 })
  } else {
    // The longest run of lines both have: how long it is from each pair on.
    const stride = columns + 1
    const common = new Uint32Array((rows + 1) * stride)
    for (let i = rows - 1; i >= 0; i--)
      for (let j = columns - 1; j >= 0; j--)
        common[i * stride + j] =
          a[start + i] === b[start + j]
            ? common[(i + 1) * stride + j + 1]! + 1
            : Math.max(common[(i + 1) * stride + j]!, common[i * stride + j + 1]!)
    let i = 0
    let j = 0
    while (i < rows || j < columns) {
      if (i < rows && j < columns && a[start + i] === b[start + j]) {
        all.push({ kind: 'same', text: b[start + j]!, line: start + j + 1 })
        i++
        j++
      } else if (i < rows && (j === columns || common[(i + 1) * stride + j]! >= common[i * stride + j + 1]!)) {
        all.push({ kind: 'remove', text: a[start + i]!, line: start + i + 1 })
        i++
      } else {
        all.push({ kind: 'add', text: b[start + j]!, line: start + j + 1 })
        j++
      }
    }
  }
  for (let k = endB; k < b.length; k++) all.push({ kind: 'same', text: b[k]!, line: k + 1 })

  const near = new Uint8Array(all.length)
  all.forEach((line, at) => {
    if (line.kind !== 'same') near.fill(1, Math.max(0, at - context), at + context + 1)
  })
  const out: DiffLine[] = []
  all.forEach((line, at) => {
    if (near[at]) out.push(line)
    else if (out.length && out.at(-1)!.kind !== 'gap') out.push({ kind: 'gap', text: '' })
  })
  if (out.at(-1)?.kind === 'gap') out.pop()
  return out
}

/** A diff as rows of the screen: line numbers, and a wash behind what was added or removed. */
export const diffRows = (lines: DiffLine[], language: string, columns: number) => {
  const digits = String(Math.max(1, ...lines.map((line) => line.line ?? 0))).length
  return lines.map((line) => {
    if (line.kind === 'gap') return dim(clip(`${' '.repeat(digits)} ⋯ ${clean(line.text)}`, columns))
    const number = String(line.line ?? '').padStart(digits)
    const code = highlight(clean(line.text), language)
    if (line.kind === 'same') return clip(`${dim(number)}   ${code}`, columns)
    const sign = line.kind === 'add' ? green('+') : red('-')
    return (line.kind === 'add' ? addedRow : removedRow)(fit(`${dim(number)} ${sign} ${code}`, columns))
  })
}

/** "+12 −3" */
export const diffCount = (lines: DiffLine[]) => {
  const added = lines.filter((line) => line.kind === 'add').length
  const removed = lines.filter((line) => line.kind === 'remove').length
  return [added && green(`+${added}`), removed && red(`−${removed}`)].filter(Boolean).join(' ')
}

export const keyHint = (key: string, what: string) => `${pink(key)} ${dim(what)}`
export const hints = (list: [key: string, what: string][], columns: number) => {
  let out = ''
  for (const [key, what] of list) {
    const next = out ? `${out}   ${keyHint(key, what)}` : keyHint(key, what)
    if (width(next) > columns) break
    out = next
  }
  return out
}
