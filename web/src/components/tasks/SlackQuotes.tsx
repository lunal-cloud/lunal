import type { SlackMessageContext } from '@lunal/shared'

export default function SlackQuotes({ context }: { context: SlackMessageContext }) {
  const url = context.threadUrl ?? context.conversationUrl
  return (
    <details className="max-w-full self-stretch rounded-lg border border-line px-3 py-2 text-sm">
      <summary className="cursor-pointer text-fg-muted">
        Slack context{context.messages.length > 0 && ` (${context.messages.length} messages)`}
      </summary>
      {url && (
        <a className="my-2 block text-brand hover:underline" href={url} target="_blank" rel="noreferrer">
          {context.threadUrl ? 'Open Slack thread' : 'Open Slack conversation'}
        </a>
      )}
      {context.messages.map(({ ts, text, speaker }) => (
        <blockquote key={ts} className="mb-2 border-l border-line pl-2">
          {speaker && <span className="mr-2 text-xs font-medium">{speaker}</span>}
          <time className="text-xs text-fg-muted">{new Date(Number(ts) * 1000).toLocaleString()}</time>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
        </blockquote>
      ))}
    </details>
  )
}
