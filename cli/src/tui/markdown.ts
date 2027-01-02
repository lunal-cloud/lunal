import { highlight } from './code.js'
import { blue, bold, dim, italic, pink, strike, underline } from './style.js'
import { clean, clip, fit, width, wrap } from './text.js'

/* An agent's markdown as lines for the terminal. Half-written markdown (a reply still coming) is fine. */

const inline = (text: string): string => {
  const code: string[] = []
  return text
    .replace(/(`+)(.+?)\1/g, (_all, _ticks, inside: string) => `\x00${code.push(pink(inside.trim())) - 1}\x00`)
    .replace(/!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_all, label: string, url: string) =>
      !label || label === url ? underline(url) : `${blue(label)} ${dim(`(${url})`)}`,
    )
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_all, a?: string, b?: string) => bold(a ?? b ?? ''))
    .replace(/(^|[^\w*])\*([^\s*][^*]*?)\*(?![\w*])/g, (_all, before: string, inside: string) => before + italic(inside))
    .replace(/(^|[^\w_])_([^\s_][^_]*?)_(?![\w_])/g, (_all, before: string, inside: string) => before + italic(inside))
    .replace(/~~(.+?)~~/g, (_all, inside: string) => strike(inside))
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')
    .replace(/\x00(\d+)\x00/g, (_all, index: string) => code[Number(index)] ?? '')
}

/** Wraps with the lines after the first set in by `indent`. */
const hang = (first: string, indent: string, text: string, columns: number) =>
  wrap(text, columns - width(first)).map((line, i) => (i ? indent : first) + line)

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => inline(cell.trim()))

const table = (rows: string[], columns: number): string[] => {
  const [head = [], ...body] = rows.filter((_, i) => i !== 1).map(cells)
  const count = head.length
  const wanted = head.map((_, i) => Math.max(3, ...[head, ...body].map((row) => width(row[i] ?? ''))))
  const room = columns - (count - 1) * 3
  // Wide columns give way until it fits.
  while (wanted.reduce((sum, w) => sum + w, 0) > room && Math.max(...wanted) > 6) wanted[wanted.indexOf(Math.max(...wanted))]!--
  const line = (row: string[], style = (text: string) => text) => {
    const parts = wanted.map((w, i) => wrap(row[i] ?? '', w))
    const tall = Math.max(...parts.map((part) => part.length))
    return Array.from({ length: tall }, (_, y) => clip(wanted.map((w, i) => style(fit(parts[i]![y] ?? '', w))).join(dim(' │ ')), columns))
  }
  return [...line(head, bold), dim(clip(wanted.map((w) => '─'.repeat(w)).join('─┼─'), columns)), ...body.flatMap((row) => line(row))]
}

export const markdown = (source: string, columns: number): string[] => {
  const lines = clean(source).split('\n')
  const out: string[] = []
  const gap = () => out.length && out.at(-1) !== '' && out.push('')
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length) out.push(...wrap(inline(paragraph.join('\n')), columns))
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = /^(\s*)(```+|~~~+)\s*([\w+#.-]*)/.exec(line)
    if (fence) {
      flush()
      const language = fence[3]!.toLowerCase()
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[2]!); i++) {
        const code = lines[i]!.startsWith(fence[1]!) ? lines[i]!.slice(fence[1]!.length) : lines[i]!
        // Code isn't wrapped at words: a line goes on below where it stopped.
        for (const part of wrap(highlight(code, language), columns - 2)) out.push(`${dim('▏')} ${part}`)
      }
      continue
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    if (heading) {
      flush()
      gap()
      out.push(...wrap(bold(inline(heading[2]!)), columns))
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      out.push(dim('─'.repeat(Math.min(columns, 40))))
      continue
    }
    if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      flush()
      let end = i + 2
      while (end < lines.length && lines[end]!.includes('|')) end++
      out.push(...table(lines.slice(i, end), columns))
      i = end - 1
      continue
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line)
    if (item) {
      flush()
      const indent = ' '.repeat(Math.min(item[1]!.length, 12))
      const mark = item[3] !== undefined ? (item[3] === ' ' ? '☐' : '☑') : /\d/.test(item[2]!) ? item[2]! : '•'
      const first = `${indent}${dim(mark)} `
      out.push(...hang(first, ' '.repeat(width(first)), inline(item[4]!), columns))
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      out.push(...hang(dim('┃ '), dim('┃ '), dim(inline(quote[1]!)), columns))
      continue
    }
    if (!line.trim()) {
      flush()
      gap()
      continue
    }
    // More of a list item, set in under it.
    if (/^\s{2,}\S/.test(line) && !paragraph.length && out.length && out.at(-1) !== '') {
      const indent = /^\s*/.exec(line)![0].slice(0, 12)
      out.push(...hang(indent, indent, inline(line.trim()), columns))
      continue
    }
    paragraph.push(line)
  }
  flush()
  while (out.at(-1) === '') out.pop()
  return out
}
