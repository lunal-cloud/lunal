import { useEffect, useRef, useState } from 'react'
import type { RequestReply, UserRequest } from '@lunal/shared'
import Button from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'

/*
 * What the agent is waiting on, above the composer: a permission, a choice or
 * a question. Answerable from the keyboard: Enter allows, Esc denies, digits
 * pick an option.
 */

const PERMISSION_TITLE = { shell: 'Run this command?', edit: 'Make this change?', tool: 'Use this tool?', other: 'Allow this?' } as const

/** Keys typed into a field are the field's. */
const typing = (event: KeyboardEvent) => {
  const target = event.target as HTMLElement | null
  return (
    !!target &&
    (target.isContentEditable || ((target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && !(target as HTMLInputElement).disabled))
  )
}

// No keys to press on a touch screen.
const Kbd = ({ children }: { children: string }) => (
  <kbd className="ml-1.5 font-sans text-[12px] font-normal tracking-[0.02em] text-current opacity-55 touch:hidden">{children}</kbd>
)

export default function RequestCard({
  request,
  more,
  focusRequest = false,
  onReply,
}: {
  request: UserRequest
  /** How many more wait after this one. */
  more: number
  focusRequest?: boolean
  onReply: (reply: RequestReply) => Promise<unknown>
}) {
  const [sending, setSending] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!focusRequest || request.kind === 'text') return
    card.current?.focus()
  }, [focusRequest, request.kind])

  const send = (key: string, reply: RequestReply) => {
    if (sending) return
    setSending(key)
    // Cleared by the request closing; on failure it can be tried again.
    void onReply(reply).catch(() => setSending(null))
  }

  useEffect(() => {
    if (request.kind === 'text') input.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (typing(event) || event.metaKey || event.ctrlKey || event.altKey) return
      if (request.kind === 'permission') {
        if (event.key === 'Enter') send('allow', { kind: 'permission', decision: 'allow' })
        else if (event.key === 'Escape') send('deny', { kind: 'permission', decision: 'deny' })
        else return
      } else if (request.kind === 'choice' && /^[1-9]$/.test(event.key)) {
        const option = request.options[Number(event.key) - 1]
        if (!option) return
        if (request.multiple) setChosen((list) => (list.includes(option.id) ? list.filter((id) => id !== option.id) : [...list, option.id]))
        else send(option.id, { kind: 'choice', chosen: [option.id] })
      } else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // One listener per request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.id])

  return (
    <div
      ref={card}
      tabIndex={focusRequest ? -1 : undefined}
      className="mb-2 animate-fade-up rounded-2xl bg-surface p-3 shadow-card"
      role="alertdialog"
      aria-label="The agent is waiting for you"
    >
      {request.kind === 'permission' ? (
        <>
          <p className="text-[13.5px] font-medium">{PERMISSION_TITLE[request.action]}</p>
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-tray px-3 py-2 font-mono text-[12px] leading-[18px] whitespace-pre-wrap break-words">
            {request.summary}
          </pre>
          {request.detail && <p className="mt-2 text-[12.5px] text-fg-subtle">{request.detail}</p>}
          <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
            {more > 0 && <span className="mr-auto text-[12px] text-fg-faint">{more} more waiting</span>}
            <Button
              variant="ghost"
              size="sm"
              loading={sending === 'deny'}
              onClick={() => send('deny', { kind: 'permission', decision: 'deny' })}
            >
              Deny<Kbd>Esc</Kbd>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={sending === 'always'}
              onClick={() => send('always', { kind: 'permission', decision: 'allow-always' })}
            >
              Always allow
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={sending === 'allow'}
              onClick={() => send('allow', { kind: 'permission', decision: 'allow' })}
            >
              Allow<Kbd>↵</Kbd>
            </Button>
          </div>
        </>
      ) : request.kind === 'choice' ? (
        <>
          <p className="text-[13.5px] font-medium">{request.question}</p>
          <ol className="mt-2 flex flex-col gap-1">
            {request.options.map((option, index) => {
              const picked = chosen.includes(option.id)
              return (
                <li key={option.id}>
                  <button
                    type="button"
                    disabled={!!sending}
                    onClick={() =>
                      request.multiple
                        ? setChosen((list) => (picked ? list.filter((id) => id !== option.id) : [...list, option.id]))
                        : send(option.id, { kind: 'choice', chosen: [option.id] })
                    }
                    className={cx(
                      'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-hover',
                      picked && 'bg-info-soft hover:bg-info-soft',
                      sending === option.id && 'opacity-60',
                    )}
                  >
                    <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-md bg-tray text-[11px] font-medium text-fg-subtle tabular-nums">
                      {index + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13.5px] leading-5">{option.label}</span>
                      {option.hint && <span className="block text-[12.5px] leading-[18px] text-fg-subtle">{option.hint}</span>}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
          {request.multiple && (
            <div className="mt-2 flex justify-end">
              <Button
                variant="primary"
                size="sm"
                disabled={!chosen.length}
                loading={sending === 'many'}
                onClick={() => send('many', { kind: 'choice', chosen })}
              >
                Send
              </Button>
            </div>
          )}
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (text.trim()) send('text', { kind: 'text', text: text.trim() })
          }}
        >
          <p className="text-[13.5px] font-medium">{request.question}</p>
          <div className="mt-2 flex gap-1.5">
            <input
              ref={input}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Your answer"
              className="h-8 min-w-0 flex-1 rounded-lg bg-tray px-3 text-[13.5px] outline-none placeholder:text-fg-faint"
            />
            <Button type="submit" variant="primary" size="sm" disabled={!text.trim()} loading={sending === 'text'}>
              Send
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
