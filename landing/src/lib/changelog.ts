// Releases for the changelog page, read at build time from the repo's
// CHANGELOG.md, so there is one source for what shipped.
import raw from '../../../CHANGELOG.md?raw'

export type Product = 'web' | 'cli'

export interface Release {
  product: Product
  version: string
  date: string
  /** Its `### ` line, or else its first change, as plain text. */
  title: string
  /** Paragraphs and bullets, as HTML (inline markdown only: code, bold, links). */
  summary: string[]
  items: string[]
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const inline = (text: string) =>
  escape(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')

// Without its markdown or its closing period.
const firstSentence = (text: string) =>
  text
    .replace(/[`*]/g, '')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .split(/(?<=[.!?]) /)[0]
    .replace(/\.$/, '')

const HEADING = /^(web|cli) (\S+) - (\d{4}-\d{2}-\d{2})$/

export const releases: Release[] = raw
  .split(/^## /m)
  .slice(1)
  .flatMap((block) => {
    const [heading, ...lines] = block.split('\n')
    const match = HEADING.exec(heading.trim())
    if (!match) return []
    const summary: string[] = []
    const items: string[] = []
    let title = ''
    let firstItem = ''
    let paragraph: string[] = []
    const flush = () => {
      if (paragraph.length) summary.push(inline(paragraph.join(' ')))
      paragraph = []
    }
    for (const line of lines) {
      const text = line.trim()
      if (text.startsWith('### ')) {
        flush()
        title ||= text.slice(4)
      } else if (text.startsWith('- ')) {
        flush()
        firstItem ||= firstSentence(text.slice(2))
        items.push(inline(text.slice(2)))
      } else if (text) {
        paragraph.push(text)
      } else {
        flush()
      }
    }
    flush()
    return [
      {
        product: match[1] as Product,
        version: match[2],
        date: match[3],
        title: title || firstItem || summary[0]?.replace(/<[^>]+>/g, '') || match[2],
        summary,
        items,
      },
    ]
  })

export const latest = (product: Product) => releases.find((release) => release.product === product)

export const isPrerelease = (version: string) => version.includes('-')

export const formatDate = (date: string, month: 'long' | 'short' = 'long') =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month, day: 'numeric', timeZone: 'UTC' })
