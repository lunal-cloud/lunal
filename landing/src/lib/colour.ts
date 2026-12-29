// A little syntax coloring for the demo code on the page.
const KEYWORDS = new Set(
  'import from export default interface type async await function return const let if else new true false null as on'.split(' '),
)

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** One line of code as HTML: strings, comments, keywords, numbers, calls and types get a class. */
export function colour(line: string): string {
  const pattern = /(\/\/.*$|#.*$)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g
  let html = ''
  let last = 0
  for (const match of line.matchAll(pattern)) {
    html += escape(line.slice(last, match.index))
    const [text, comment, string, number, word] = match
    if (comment) html += `<span class="c-comment">${escape(text)}</span>`
    else if (string) html += `<span class="c-string">${escape(text)}</span>`
    else if (number) html += `<span class="c-number">${text}</span>`
    else if (word && KEYWORDS.has(word)) html += `<span class="c-keyword">${text}</span>`
    else if (word && line[match.index! + text.length] === '(') html += `<span class="c-fn">${text}</span>`
    else if (word && /^[A-Z][a-z]/.test(word)) html += `<span class="c-type">${text}</span>`
    else html += escape(text)
    last = match.index! + text.length
  }
  return html + escape(line.slice(last))
}
