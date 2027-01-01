import type { SlackMessageContext } from '@lunal/shared'
import SlackQuotes from '@/components/tasks/SlackQuotes'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { finalReply, type RunState, type Step, type TodoItem, type Usage } from '@lunal/shared'
import { IconCheck, IconChevronRight, IconError } from '@/icons'
import BouncingDots from '@/components/ui/BouncingDots'
import Skeleton from '@/components/ui/Skeleton'
import { Notice } from '@/components/ui/Card'
import CopyButton from '@/components/ui/CopyButton'
import { cx } from '@/components/ui/cx'
import { MarkdownPart } from '@/components/tasks/Markdown'
import { SentAttachments, type AttachmentInfo } from '@/components/tasks/Attachments'
import { duration } from '@/lib/time'
import { StepRow, type WorkStep } from './StepRow'

/*
 * An agent's run, live or finished. While it runs everything shows as it
 * happens; once it's done the work folds away under one line and the answer
 * stays. Only what changed re-renders: streamed text re-parses just its last
 * paragraph, and step rows are memoized on their own step. What the user sent
 * while it worked (steers) shows where the agent took it in, and stays out
 * of the fold.
 */

/** Splits markdown into its top-level blocks (at blank lines outside code fences). */
const blocksOf = (text: string) => {
  const blocks: string[] = []
  let current: string[] = []
  let fence: string | null = null
  for (const line of text.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && (!fence || marker.startsWith(fence))) fence = fence ? null : marker
    if (!fence && line.trim() === '' && current.length) {
      blocks.push(current.join('\n'))
      current = []
    } else if (fence || line.trim() !== '') current.push(line)
  }
  if (current.length) blocks.push(current.join('\n'))
  return blocks
}

/**
 * Streamed text revealed at a steady pace, the way it's typed, instead of in
 * the lumps the model sends: at least 60 characters a second, faster the
 * further it's behind (a lump is caught up in about a fifth of a second). Text
 * already there when it mounts (a finished reply), or that came while the tab
 * was hidden, shows at once: there's nothing to watch being typed.
 */
const CATCH_UP_LIMIT = 600
const useSmoothText = (text: string) => {
  const [shown, setShown] = useState(text.length)
  const shownRef = useRef(text.length)
  const targetRef = useRef(text)
  targetRef.current = text
  useEffect(() => {
    // Replaced or cut short (no animating backwards), hidden, or far behind (back on the tab): all at once.
    if (
      text.length < shownRef.current ||
      document.hidden ||
      text.length - shownRef.current > CATCH_UP_LIMIT ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      shownRef.current = text.length
      setShown(text.length)
      return
    }
    if (shownRef.current === text.length) return
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const target = targetRef.current.length
      const behind = target - shownRef.current
      if (behind <= 0) return
      const elapsed = Math.min(100, now - last)
      last = now
      const perSecond = Math.max(60, behind * 5)
      shownRef.current = Math.min(target, shownRef.current + Math.max(1, Math.round((perSecond * elapsed) / 1000)))
      setShown(shownRef.current)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [text])
  return shown >= text.length ? text : text.slice(0, shown)
}

/** Markdown that grows as the agent writes: finished blocks stay rendered, only the last one changes. */
export const StreamText = memo(function StreamText({ text: full, className }: { text: string; className?: string }) {
  const text = useSmoothText(full)
  const blocks = useMemo(() => blocksOf(text), [text])
  return (
    <div className={cx('markdown text-[15px] leading-relaxed', className)}>
      {blocks.map((block, index) => (
        <MarkdownPart key={index} text={block} />
      ))}
    </div>
  )
})

/** Seconds since `from`, ticking on its own so nothing else re-renders. */
function Elapsed({ from }: { from: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="tabular-nums">{duration(now - from)}</span>
}

const Thought = memo(function Thought({ step }: { step: Extract<Step, { kind: 'thought' }> }) {
  const [open, setOpen] = useState(false)
  const running = step.state === 'running'
  const label = running ? 'Thinking' : step.endedAt ? `Thought for ${duration(step.endedAt - step.startedAt)}` : 'Thought'
  const text = step.text.trim()
  return (
    <div>
      <button
        type="button"
        disabled={!text}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={text ? open : undefined}
        className="-ml-1 flex h-6 items-center gap-1 rounded-md px-1 text-[12.5px] font-medium text-fg-subtle transition-colors enabled:hover:text-foreground"
      >
        <span className="shimmer" data-active={running || undefined} data-text={label}>
          {label}
        </span>
        {text && <IconChevronRight className={cx('size-3 transition-transform duration-150', open && 'rotate-90')} />}
      </button>
      {open && text && (
        <StreamText text={text} className="mt-1 border-l-2 border-border pl-3 text-[13.5px]! leading-[22px]! text-fg-muted" />
      )}
    </div>
  )
})

const TodoList = memo(function TodoList({ items }: { items: TodoItem[] }) {
  const done = items.filter((item) => item.state === 'done').length
  return (
    <div className="rounded-xl bg-surface p-1 shadow-card">
      <div className="flex h-7 items-center justify-between px-2 text-[12px] font-medium text-fg-subtle">
        <span>Plan</span>
        <span className="tabular-nums">
          {done}/{items.length}
        </span>
      </div>
      <ol className="flex flex-col pb-1">
        {items.map((item, index) => (
          <li key={index} className="flex min-h-7 items-start gap-2 px-2 py-1 text-[13px] leading-5">
            <span
              className={cx(
                'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                item.state === 'done'
                  ? 'border-success bg-success text-background'
                  : item.state === 'active'
                    ? 'border-info'
                    : 'border-border-strong',
              )}
            >
              {item.state === 'done' && <IconCheck className="size-2.5" />}
              {item.state === 'active' && <span className="size-1.5 rounded-full bg-info" />}
            </span>
            <span
              className={cx(
                item.state === 'done' && 'text-fg-subtle line-through decoration-fg-faint',
                item.state === 'active' && 'font-medium',
              )}
            >
              {item.text}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
})

type SteerStep = Extract<Step, { kind: 'steer' }>

const STEER_NOTE = { running: 'Waiting for the agent to take it in', failed: 'Didn’t reach the agent' } as const

/**
 * A message the user sent while the agent worked: their bubble, at the point
 * the agent took it in. `note` says what's become of it while it isn't in.
 */
export const SteerBubble = memo(function SteerBubble({
  taskId,
  text,
  files,
  slackContext,
  note,
}: {
  taskId: string
  text: string
  files?: AttachmentInfo[]
  slackContext?: SlackMessageContext
  note?: string
}) {
  return (
    <div className="flex justify-end">
      <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-1">
        <SentAttachments taskId={taskId} files={files} small />
        {text && (
          <p className="max-w-full overflow-hidden rounded-[14px] rounded-br-md bg-brand/10 px-3.5 py-2 text-[14px] leading-[22px] whitespace-pre-wrap [overflow-wrap:anywhere] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--brand)_30%,transparent)]">
            {text}
          </p>
        )}
        {slackContext && <SlackQuotes context={slackContext} />}
        {note && <span className="px-1 text-[12px] text-fg-faint">{note}</span>}
      </div>
    </div>
  )
})

const steerNote = (step: SteerStep) => (step.state === 'running' ? STEER_NOTE.running : step.state === 'ok' ? undefined : STEER_NOTE.failed)

type Block =
  | { type: 'reply'; step: Extract<Step, { kind: 'reply' }> }
  | { type: 'steer'; step: SteerStep }
  | { type: 'thought'; step: Extract<Step, { kind: 'thought' }> }
  | { type: 'todo'; step: Extract<Step, { kind: 'todo' }> }
  | { type: 'work'; steps: WorkStep[] }

/** Runs of work steps share one card; replies, thoughts and the plan sit between them. */
const blocksFor = (steps: Step[]) =>
  steps.reduce<Block[]>((blocks, step) => {
    if (step.kind === 'reply') {
      if (step.text.trim()) blocks.push({ type: 'reply', step })
    } else if (step.kind === 'thought') blocks.push({ type: 'thought', step })
    else if (step.kind === 'todo') blocks.push({ type: 'todo', step })
    else if (step.kind === 'steer') blocks.push({ type: 'steer', step })
    else {
      const last = blocks.at(-1)
      if (last?.type === 'work') last.steps.push(step)
      else blocks.push({ type: 'work', steps: [step] })
    }
    return blocks
  }, [])

function Timeline({ taskId, steps, waitingSteps }: { taskId: string; steps: Step[]; waitingSteps: Set<string> }) {
  const blocks = blocksFor(steps)
  return (
    <div className="flex flex-col gap-3">
      {blocks.map((block) =>
        block.type === 'reply' ? (
          <StreamText key={block.step.id} text={block.step.text} />
        ) : block.type === 'steer' ? (
          <SteerBubble
            key={block.step.id}
            taskId={taskId}
            text={block.step.text}
            files={block.step.files}
            slackContext={block.step.slackContext}
            note={steerNote(block.step)}
          />
        ) : block.type === 'thought' ? (
          <Thought key={block.step.id} step={block.step} />
        ) : block.type === 'todo' ? (
          <TodoList key={block.step.id} items={block.step.items} />
        ) : (
          <ol key={block.steps[0]!.id} className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-card">
            {block.steps.map((step) => (
              <StepRow key={step.id} step={step} waiting={waitingSteps.has(step.id)} />
            ))}
          </ol>
        ),
      )}
    </div>
  )
}

const RESULT_LABEL = { running: 'Working', done: 'Worked', failed: 'Failed', stopped: 'Stopped' } as const

/** The run, as the agent's reply in the chat. */
export default function RunView({ taskId, run, error, since }: { taskId: string; run: RunState; error?: string | null; since?: number }) {
  const live = run.status === 'running'
  const [showWork, setShowWork] = useState(false)
  const waitingSteps = useMemo(() => new Set(run.waiting.flatMap((request) => (request.stepId ? [request.stepId] : []))), [run.waiting])
  const answer = live ? '' : finalReply(run)
  // Once done, the answer shows on its own and the rest is the work behind it.
  const work = useMemo(() => {
    if (live) return run.steps
    const last = run.steps.findLastIndex((step) => step.kind === 'reply' && step.text.trim())
    return last === -1 ? run.steps : run.steps.filter((_, index) => index !== last)
  }, [live, run.steps])
  const workCount = work.filter((step) => step.kind !== 'reply' && step.kind !== 'steer').length
  // Folded away with the work, the user's own messages would be lost from the chat: they stay out.
  const steers = useMemo(() => run.steps.filter((step): step is SteerStep => step.kind === 'steer'), [run.steps])
  const notices = run.notices.filter((notice) => notice.level !== 'info' || live)

  return (
    <div className="group">
      <div className="mb-3 flex items-center gap-2 text-[12.5px] text-fg-subtle">
        {live ? (
          <>
            {/* From when the message was sent, as the reply's loader before this counted: no jump back to 0s. */}
            <Elapsed from={Math.min(since ?? run.startedAt, run.startedAt)} />
            {/* Until the agent shows something, the same "Thinking" as before it started: one loader, not two. */}
            {run.steps.length === 0 && (
              <span className="shimmer font-medium" data-active data-text="Thinking">
                Thinking
              </span>
            )}
          </>
        ) : workCount > 0 ? (
          <button
            type="button"
            onClick={() => setShowWork((value) => !value)}
            aria-expanded={showWork}
            className="-ml-1.5 flex h-6 items-center gap-1 rounded-md pr-2 pl-1 font-medium transition-colors hover:bg-wash hover:text-foreground"
          >
            <IconChevronRight className={cx('size-3.5 transition-transform duration-200 ease-soft', showWork && 'rotate-90')} />
            <span className={run.status === 'failed' ? 'text-danger' : undefined}>{RESULT_LABEL[run.status]}</span>
            {run.endedAt && <span className="tabular-nums">for {duration(run.endedAt - run.startedAt)}</span>}
            <span className="text-fg-faint">·</span>
            <span className="tabular-nums">
              {workCount} {workCount === 1 ? 'step' : 'steps'}
            </span>
          </button>
        ) : (
          <span className="font-medium">
            <span className={run.status === 'failed' ? 'text-danger' : undefined}>{RESULT_LABEL[run.status]}</span>
            {run.endedAt && <span className="tabular-nums"> for {duration(run.endedAt - run.startedAt)}</span>}
          </span>
        )}
        <span className="h-px flex-1 bg-border" />
      </div>

      {live && run.steps.length === 0 && <Skeleton widths={[75, 50]} className="gap-3 pt-1.5" />}

      {(live || showWork) && work.length > 0 && (
        <div
          className={cx(
            !live && 'mb-4 animate-fade-up [&_.markdown]:text-[13.5px] [&_.markdown]:leading-[22px] [&_.markdown]:text-fg-muted',
          )}
        >
          <Timeline taskId={taskId} steps={work} waitingSteps={waitingSteps} />
        </div>
      )}

      {!live && !showWork && steers.length > 0 && (
        <div className="mb-4 flex flex-col gap-3">
          {steers.map((step) => (
            <SteerBubble
              key={step.id}
              taskId={taskId}
              text={step.text}
              files={step.files}
              slackContext={step.slackContext}
              note={steerNote(step)}
            />
          ))}
        </div>
      )}

      {answer && <StreamText text={answer} />}

      {notices.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1">
          {notices.slice(-3).map((notice, index) => (
            <li
              key={index}
              className={cx(
                'text-[12.5px]',
                notice.level === 'error' ? 'text-danger' : notice.level === 'warning' ? 'text-warning' : 'text-fg-subtle',
              )}
            >
              {notice.text}
            </li>
          ))}
        </ul>
      )}

      {!live && (error || run.error) && run.status === 'failed' && (
        <Notice tone="danger" icon={<IconError />} className="mt-3">
          {error || run.error}
        </Notice>
      )}

      {live && (
        <div className="mt-2 flex h-[30px] items-center">
          <BouncingDots />
        </div>
      )}

      {!live && answer && (
        <div className="mt-2 -ml-1.5 flex h-[30px] items-center gap-0.5 opacity-60 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
          <CopyButton text={answer} label="Copy reply" />
          {run.usage && <UsageLine usage={run.usage} />}
        </div>
      )}
    </div>
  )
}

/** "12.4k" for token counts. */
const tokens = (count: number) =>
  count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count)

/** What the run used: tokens in and out, how full the context is, and the cost when the agent knows it. */
function UsageLine({ usage }: { usage: Usage }) {
  const parts: string[] = []
  if (usage.inputTokens || usage.outputTokens) parts.push(`${tokens(usage.inputTokens)} in · ${tokens(usage.outputTokens)} out`)
  if (usage.contextTokens && usage.contextLimit)
    parts.push(`${Math.max(1, Math.round((usage.contextTokens / usage.contextLimit) * 100))}% context`)
  if (usage.costUsd !== undefined) parts.push(`$${usage.costUsd.toFixed(3)}`)
  if (!parts.length) return null
  const title = [
    `Input: ${usage.inputTokens.toLocaleString()} tokens${usage.cachedTokens ? ` (${usage.cachedTokens.toLocaleString()} from cache)` : ''}`,
    `Output: ${usage.outputTokens.toLocaleString()} tokens`,
    usage.contextTokens && usage.contextLimit
      ? `Context: ${usage.contextTokens.toLocaleString()} of ${usage.contextLimit.toLocaleString()} tokens`
      : '',
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <span className="ml-1 text-[11.5px] text-fg-faint tabular-nums" title={title}>
      {parts.join(' · ')}
    </span>
  )
}
