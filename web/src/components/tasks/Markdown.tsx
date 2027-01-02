import { memo, type ComponentProps } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useOpenInBrowser } from '@/components/tasks/openInBrowser'
import { desktop } from '@/lib/desktop'
import { isLocalUrl } from '@/lib/localAddress'
import { MarkdownImage } from '@/components/tasks/taskFiles'

function Link({ node: _node, href, ...props }: ComponentProps<'a'> & { node?: unknown }) {
  const openInBrowser = useOpenInBrowser()
  // Servers in the sandbox open in the task's browser; anything else in a new tab.
  if (!openInBrowser || !isLocalUrl(href)) return <a {...props} href={href} target="_blank" rel="noreferrer" />
  return (
    <a
      {...props}
      href={href}
      title={desktop ? 'Open in your browser' : "Open in the task's browser"}
      onClick={(event) => {
        // Modified clicks keep their usual meaning (copy link, new tab…).
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        openInBrowser(href!)
      }}
    />
  )
}

const COMPONENTS: Components = { a: Link, img: MarkdownImage }
const PLUGINS = [remarkGfm]

/** Markdown without a wrapper, for a part of a longer text. Re-renders only when its text changes. */
export const MarkdownPart = memo(function MarkdownPart({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>
      {text}
    </ReactMarkdown>
  )
})

/** Agent replies. Raw HTML is not rendered (react-markdown's default). */
export default function Markdown({ children }: { children: string }) {
  return (
    <div className="markdown text-[15px] leading-relaxed">
      <MarkdownPart text={children} />
    </div>
  )
}
