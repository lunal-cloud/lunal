import type { FileChange, RunState, Step } from '@lunal/shared'
import { finalReply } from '@lunal/shared'
import type { OldStep, TaskMessage } from '../api/types.js'
import { diffCount, diffRows, languageOf, parseDiff } from '../tui/code.js'
import { markdown } from '../tui/markdown.js'
import { blue, bold, dim, green, italic, pink, red, spin, wash, yellow } from '../tui/style.js'
import { clean, clip, fit, oneLine, wrap } from '../tui/text.js'

/*
 * A chat as lines. Each piece (a message, a step) is turned into lines once
 * and kept until it or the width changes, so a long chat costs nothing while
 * the next reply streams in.
 */

const base = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path
const VERBS: Record<FileChange['op'], [string, string]> = {
  create: ['Creating', 'Created'],
  modify: ['Editing', 'Edited'],
  delete: ['Deleting', 'Deleted'],
  move: ['Moving', 'Moved'],
}

/** Lunal's own tools, as what they do: while it runs, after, and the input that says to what. */
const TOOLS: Record<string, [string, string, string?]> = {
  'terminal.list': ['Checking your terminals', 'Checked your terminals'],
  'terminal.read': ['Reading your terminal', 'Read your terminal'],
  'terminal.type': ['Typing in your terminal', 'Typed in your terminal', 'text'],
  'terminal.press_key': ['Pressing in your terminal', 'Pressed in your terminal', 'key'],
  'preview.link': ['Getting a public link', 'Got a public link', 'port'],
  'desktop.start': ['Starting the desktop', 'Started the desktop'],
  'desktop.screenshot': ['Looking at the desktop', 'Looked at the desktop'],
  'desktop.open_url': ['Opening on the desktop', 'Opened on the desktop', 'url'],
  'desktop.click': ['Clicking on the desktop', 'Clicked on the desktop'],
  'desktop.drag': ['Dragging on the desktop', 'Dragged on the desktop'],
  'desktop.scroll': ['Scrolling the desktop', 'Scrolled the desktop'],
  'desktop.type': ['Typing on the desktop', 'Typed on the desktop', 'text'],
  'desktop.press_key': ['Pressing on the desktop', 'Pressed on the desktop', 'keys'],
}

type Work = Exclude<Step, { kind: 'reply' | 'thought' | 'todo' | 'steer' }>

export const describe = (step: Work): [verb: string, subject: string] => {
  const now = step.state === 'running'
  switch (step.kind) {
    case 'shell':
      return [now ? 'Running' : 'Ran', step.command]
    case 'edit': {
      const ops = new Set(step.changes.map((change) => change.op))
      const verb = VERBS[ops.size === 1 ? [...ops][0]! : 'modify'][now ? 0 : 1]
      const names = step.changes.map((change) => base(change.path))
      return [verb, names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ')]
    }
    case 'read':
      return [now ? 'Reading' : 'Read', step.paths.map(base).join(', ')]
    case 'find':
      return [
        step.scope === 'web'
          ? now
            ? 'Searching the web'
            : 'Searched the web'
          : step.scope === 'files'
            ? now
              ? 'Finding files'
              : 'Found files'
            : now
              ? 'Searching'
              : 'Searched',
        step.query,
      ]
    case 'fetch':
      return [now ? 'Fetching' : 'Fetched', step.url]
    case 'delegate':
      return [now ? 'Delegating' : 'Delegated', step.task]
    case 'tool': {
      const ours = TOOLS[`${step.source}.${step.name}`]
      if (ours) return [ours[now ? 0 : 1], ours[2] ? String((step.input as Record<string, unknown> | null)?.[ours[2]] ?? '') : '']
      const name = step.name.replace(/_/g, ' ')
      return [name.charAt(0).toUpperCase() + name.slice(1), step.source ?? '']
    }
  }
}

const INDENT = '  '
const inset = (lines: string[], indent = INDENT) => lines.map((line) => (line ? indent + line : line))
/** The end of a command's output, or its start and end when it's all asked for. */
const MORE = 60
const output = (text: string, columns: number, all: boolean) => {
  const lines = clean(text)
    .replace(/\s+$/, '')
    .split('\n')
    .filter((line, i, list) => line || list[i - 1])
  if (!lines[0]) return []
  const shown = all ? lines.slice(-MORE) : lines.slice(-3)
  const hidden = lines.length - shown.length
  return [
    ...(hidden ? [dim(`  ⋯ ${hidden} more ${hidden === 1 ? 'line' : 'lines'}`)] : []),
    ...shown.map((line) => dim(clip(`  ${line}`, columns))),
  ]
}

const stepLines = (step: Step, columns: number, open: boolean, live: boolean): string[] => {
  const room = columns - 2
  switch (step.kind) {
    case 'reply':
      return step.text.trim() ? markdown(step.text, columns) : []
    case 'thought': {
      if (!step.text.trim()) return []
      const lines = wrap(oneLine(step.text), room)
      const shown = open
        ? wrap(clean(step.text).trim(), room)
        : step.state === 'running'
          ? lines.slice(-2)
          : lines.slice(0, 1).map((line) => clip(line + (lines.length > 1 ? '…' : ''), room))
      return inset(shown.map((line) => dim(italic(line))))
    }
    case 'todo':
      return step.items.map((item) =>
        clip(
          item.state === 'done'
            ? `${green('☑')} ${dim(oneLine(item.text))}`
            : item.state === 'active'
              ? `${pink('▸')} ${bold(oneLine(item.text))}`
              : `${dim('☐')} ${oneLine(item.text)}`,
          columns,
        ),
      )
    case 'steer': {
      const note = step.state === 'running' ? 'Waiting for the agent to take it in' : step.state === 'ok' ? null : 'Didn’t reach the agent'
      return [
        ...yours(
          step.text,
          step.files?.map((file) => file.name),
          columns,
        ),
        ...(note ? [dim(`  ${note}`)] : []),
      ]
    }
  }
  const [verb, subject] = describe(step)
  const mark = step.state === 'ok' ? green('●') : step.state === 'running' ? null : red('●')
  const diffs =
    step.kind === 'edit'
      ? step.changes.filter((change) => change.diff).map((change) => ({ path: change.path, lines: parseDiff(change.diff!) }))
      : []
  const count = diffCount(diffs.flatMap((diff) => diff.lines))
  const exit = step.kind === 'shell' && step.exitCode ? red(`exit ${step.exitCode}`) : ''
  const detail = [count, exit].filter(Boolean).join(' ')
  const line = `${bold(verb)} ${step.kind === 'shell' ? blue(oneLine(subject)) : oneLine(subject)}`
  const lines = [
    `${mark ?? '\x01'} ${clip(line, room - (detail ? detail.replace(/\x1b\[[0-9;]*m/g, '').length + 1 : 0))}${detail ? ` ${detail}` : ''}`,
  ]
  if (open && step.kind === 'shell' && (step.command.includes('\n') || step.command.length > room))
    lines.push(...inset(wrap(clean(step.command), room).map(blue)))
  for (const { path, lines: diff } of diffs) {
    if (!open && !live) continue
    if (step.kind === 'edit' && step.changes.length > 1) lines.push(dim(`  ${clip(clean(path), room)}`))
    const shown = open ? diff : diff.slice(0, 12)
    lines.push(...inset(diffRows(shown, languageOf(path), room)))
    if (shown.length < diff.length) lines.push(dim(`  ⋯ ${diff.length - shown.length} more lines`))
  }
  if (open && step.kind === 'edit' && step.changes.length > 1 && !diffs.length)
    lines.push(...step.changes.map((change) => dim(`  ${clip(clean(change.path), room)}`)))
  if (open && step.kind === 'read' && step.paths.length > 1) lines.push(...step.paths.map((path) => dim(`  ${clip(clean(path), room)}`)))
  if (open && step.kind === 'tool' && step.input !== undefined)
    lines.push(
      ...inset(
        wrap(clean(JSON.stringify(step.input)), room)
          .slice(0, 12)
          .map(dim),
      ),
    )
  if ('output' in step && step.output && (open || (live && (step.state !== 'ok' || step.kind === 'shell'))))
    lines.push(...output(step.output, columns, open))
  if (step.error) lines.push(...inset(wrap(red(clean(step.error)), room)))
  return lines
}

/** Something you said. */
export const yours = (text: string, files: string[] | undefined, columns: number) => [
  ...wrap(clean(text).trim(), columns - 4).map((line, i) => wash(fit(`${i ? ' ' : pink('❯')} ${line}`, columns))),
  ...(files?.length ? [wash(fit(`  ${dim(files.map((name) => `⎘ ${oneLine(name)}`).join('  '))}`, columns))] : []),
]

const keptSteps = new WeakMap<Step, { key: string; lines: string[] }>()
const linesOf = (step: Step, columns: number, open: boolean, live: boolean) => {
  const key = `${columns} ${open} ${live}`
  const known = keptSteps.get(step)
  let lines = known?.key === key ? known.lines : null
  if (!lines) keptSteps.set(step, { key, lines: (lines = stepLines(step, columns, open, live)) })
  // A step at work turns: its mark is put in as it's drawn.
  return step.state === 'running' && lines[0]?.startsWith('\x01') ? [spin() + lines[0].slice(1), ...lines.slice(1)] : lines
}

export const tookText = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return seconds < 60 ? `${seconds}s` : minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

const isWork = (step: Step | undefined) => !!step && !['reply', 'thought', 'todo', 'steer'].includes(step.kind)

export interface ChatLine {
  text: string
  /** Clicking it folds or unfolds this message's work. */
  toggles?: string
}
const plain = (lines: string[]): ChatLine[] => lines.map((text) => ({ text }))
const GAP: ChatLine = { text: '' }

const runLines = (message: TaskMessage, raw: RunState, columns: number, open: boolean): ChatLine[] => {
  // Saved as running, but its message is over: core lost it.
  const ended = raw.status === 'running' && message.status !== 'RUNNING'
  const run: RunState = ended
    ? { ...raw, status: message.status === 'FAILED' ? 'failed' : 'done', endedAt: raw.startedAt + (message.durationMs ?? 0), waiting: [] }
    : raw
  const live = run.status === 'running'
  const out: ChatLine[] = []
  let steps = run.steps
  let answer = ''
  if (!live) {
    answer = finalReply(run)
    const last = steps.findLastIndex((step) => step.kind === 'reply' && !!step.text.trim())
    if (last !== -1) steps = steps.filter((_, i) => i !== last)
    const count = steps.filter((step) => step.kind !== 'reply' && step.kind !== 'steer').length
    const word = run.status === 'stopped' ? yellow('Stopped after') : run.status === 'failed' ? red('Failed after') : dim('Worked for')
    const text = `${word} ${dim(tookText((run.endedAt ?? run.startedAt) - run.startedAt))}${count ? dim(` · ${plural(count, 'step')} ${open ? '▾' : '▸'}`) : ''}`
    out.push({ text, toggles: count ? message.id : undefined }, GAP)
    // What you said meanwhile stays out of the fold.
    if (!open) steps = steps.filter((step) => step.kind === 'steer')
  }
  steps.forEach((step, i) => {
    const lines = linesOf(step, columns, open, live)
    if (!lines.length) return
    out.push(...plain(lines))
    // Commands and edits in a row stay together.
    if (!(isWork(step) && isWork(steps[i + 1]) && lines.length === 1)) out.push(GAP)
  })
  if (answer) out.push(...plain(linesOf({ kind: 'reply', id: '', state: 'ok', startedAt: 0, text: answer }, columns, false, false)), GAP)
  for (const notice of run.notices.filter((entry) => live || entry.level !== 'info').slice(-3)) {
    const color = notice.level === 'error' ? red : notice.level === 'warning' ? yellow : dim
    out.push(...plain(wrap(color(`! ${oneLine(notice.text)}`), columns)))
  }
  const error = message.error || run.error
  if (run.status === 'failed' && error) out.push(...plain(wrap(red(clean(error)), columns)))
  return out
}

const OLD_NAMES: Record<string, string> = {
  Bash: 'Ran',
  Read: 'Read',
  Edit: 'Edited',
  Write: 'Wrote',
  Grep: 'Searched',
  Glob: 'Found files',
  WebFetch: 'Fetched',
}
const oldLines = (message: TaskMessage, columns: number, open: boolean): ChatLine[] => {
  const out: ChatLine[] = []
  const steps = message.steps ?? []
  const tools = steps.filter((step): step is Extract<OldStep, { type: 'tool' }> => step.type === 'tool')
  if (message.status !== 'RUNNING' && message.durationMs)
    out.push(
      {
        text: dim(
          `Worked for ${tookText(message.durationMs)}${tools.length ? ` · ${plural(tools.length, 'step')} ${open ? '▾' : '▸'}` : ''}`,
        ),
        toggles: tools.length ? message.id : undefined,
      },
      GAP,
    )
  if (open || message.status === 'RUNNING')
    for (const step of steps)
      out.push(
        ...(step.type === 'text'
          ? [...plain(markdown(step.text, columns)), GAP]
          : plain([
              clip(
                `${step.status === 'error' ? red('●') : green('●')} ${bold(OLD_NAMES[step.name] ?? step.name)} ${oneLine(step.summary)}`,
                columns,
              ),
            ])),
      )
  if (message.content) out.push(...plain(markdown(message.content, columns)))
  if (message.error) out.push(...plain(wrap(red(clean(message.error)), columns)))
  return out
}

const keptMessages = new WeakMap<TaskMessage, { key: string; lines: ChatLine[] }>()

/** One message as lines. `live`: its run as it streams, in place of the saved one. */
export const messageLines = (message: TaskMessage, live: RunState | null, columns: number, open: boolean): ChatLine[] => {
  const key = `${columns} ${open}`
  const known = live || message.status === 'RUNNING' ? undefined : keptMessages.get(message)
  if (known?.key === key) return known.lines
  const run = live ?? message.run
  const lines =
    message.role === 'USER'
      ? plain(
          yours(
            message.content,
            message.attachments?.map((file) => file.name),
            columns,
          ),
        )
      : run
        ? runLines(message, run, columns, open)
        : oldLines(message, columns, open)
  while (lines.at(-1)?.text === '') lines.pop()
  lines.push(GAP)
  if (!live && message.status !== 'RUNNING') keptMessages.set(message, { key, lines })
  return lines
}
