import { useMemo, useState, type ReactNode } from 'react'
import { isAxiosError } from 'axios'
import { useQueryClient } from '@tanstack/react-query'
import { IconBranch, IconChevronRight, IconError } from '@/icons'
import Skeleton from '@/components/ui/Skeleton'
import { EntryIcon, TreeSkeleton } from '@/components/tasks/fileBits'
import PanelNote from '@/components/tasks/PanelNote'
import Button from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import { useGitFile, useTaskChanges, useTaskFile, type Task } from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { changeStyle } from '@/lib/gitStatus'
import { lineDiff, type DiffHunk } from '@/lib/lineDiff'
import { openInEditor } from '@/lib/openWith'

/** With more files than this they start folded: each open one is read from the sandbox. */
const OPEN_FILES = 8
/** Lines shown of one file until asked for the rest. */
const LINES = 400

const COLORS = { same: '', gone: 'bg-danger-soft', new: 'bg-success-soft' }

/** The desktop app: what changed since the last commit, file by file, to read. Editing is the user's own editor's. */
export default function DiffPanel({ task }: { task: Task }) {
  const { changes, root } = useTaskChanges(task)
  const files = useMemo(() => [...changes].sort(([a], [b]) => a.localeCompare(b)), [changes])
  /** Files folded or unfolded by hand. */
  const [picked, setPicked] = useState<Readonly<Record<string, boolean>>>({})

  if (!task.sandbox?.workPath) {
    if (task.status === 'RUNNING') return <TreeSkeleton />
    return <PanelNote icon={<IconBranch />} title="No repo yet" hint="Changes show up once the agent clones the repo" />
  }
  if (root.isLoading) return <TreeSkeleton />
  if (root.isError)
    return <PanelNote icon={<IconError />} title="Couldn't load the changes" hint={apiErrorMessage(root.error, 'Try again in a moment')} />
  if (!files.length)
    return <PanelNote icon={<IconBranch />} title="No changes" hint="What the agent changes shows here until it's committed" />

  return (
    <ul className="pb-4">
      {files.map(([path, status]) => {
        const open = picked[path] ?? files.length <= OPEN_FILES
        return (
          <FileChanges
            key={path}
            taskId={task.id}
            path={path}
            status={status}
            open={open}
            onToggle={() => setPicked((all) => ({ ...all, [path]: !open }))}
          />
        )
      })}
    </ul>
  )
}

function FileChanges({
  taskId,
  path,
  status,
  open,
  onToggle,
}: {
  taskId: string
  path: string
  status: string
  open: boolean
  onToggle: () => void
}) {
  const queryClient = useQueryClient()
  const before = useGitFile(taskId, path, 'HEAD', open)
  const after = useTaskFile(taskId, open ? path : null)
  // A deleted file isn't on disk: its new side is empty.
  const gone = isAxiosError(after.error) && after.error.response?.status === 404
  const loading = before.isLoading || after.isLoading
  const failure = before.error ?? (gone ? null : after.error)
  const picture = after.data?.kind === 'image' && after.data.base64
  const unreadable =
    before.data?.binary || before.data?.tooLarge || (!gone && after.data && (after.data.content === null || after.data.tooLarge))

  const original = before.data?.content ?? ''
  const modified = gone ? '' : (after.data?.content ?? '')
  const ready = open && !loading && !failure && !unreadable
  const diff = useMemo(() => (ready ? lineDiff(original, modified) : null), [ready, original, modified])

  const style = changeStyle(status)
  const slash = path.lastIndexOf('/')
  const openAt = (line: number) => void openInEditor(queryClient, taskId, [path], line)
  const openable = !gone && !status.includes('D')

  return (
    <li className="border-b border-border">
      <div className="sticky top-0 z-10 flex h-9 items-center gap-1 bg-background pr-2">
        <button
          type="button"
          aria-expanded={open}
          title={`${path} · ${style.title}`}
          onClick={onToggle}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left text-[13px] focus-visible:outline-offset-[-2px]"
        >
          <IconChevronRight className={cx('size-3.5 shrink-0 text-fg-faint', open && 'rotate-90')} />
          <EntryIcon name={path.slice(slash + 1)} />
          <span className={cx('min-w-0 truncate', status.includes('D') && 'line-through')}>{path.slice(slash + 1)}</span>
          {slash > 0 && <span className="min-w-0 shrink-[4] truncate text-[12px] text-fg-subtle">{path.slice(0, slash)}</span>}
        </button>
        {diff && (
          <span className="flex shrink-0 gap-1.5 px-1 font-mono text-[11.5px] tabular-nums">
            {diff.added > 0 && <span className="text-success">+{diff.added}</span>}
            {diff.removed > 0 && <span className="text-danger">−{diff.removed}</span>}
          </span>
        )}
        {/* Folded, there are no line counts to tell a new or deleted file by. */}
        {!open && style.title !== 'Modified' && (
          <span className={cx('shrink-0 px-1 text-[12px]', style.className)}>{status === '??' ? 'New' : style.title}</span>
        )}
      </div>
      {open &&
        (loading ? (
          // Where the code starts, under the "Line 12" row, a bar per 20px line.
          <Skeleton widths={[62, 44, 78]} className="h-24 gap-2.5 overflow-hidden pt-7 pr-2 pl-14" />
        ) : failure ? (
          <Note>{apiErrorMessage(failure, "Couldn't load this file.")}</Note>
        ) : picture ? (
          <img src={`data:${after.data!.mime};base64,${picture}`} alt={path} className="mx-auto max-h-80 max-w-full p-3" />
        ) : unreadable ? (
          <Note>This file is binary or too large to compare here.</Note>
        ) : !diff ? (
          <Note>Too much changed to compare here. Open it in your editor instead.</Note>
        ) : diff.hunks.length ? (
          <Diff hunks={diff.hunks} onOpenAt={openable ? openAt : undefined} />
        ) : (
          <Note>No changed lines.</Note>
        ))}
    </li>
  )
}

/** The first `count` lines of a diff. */
const firstLines = (hunks: DiffHunk[], count: number) => {
  const shown: DiffHunk[] = []
  let left = count
  for (const hunk of hunks) {
    if (left <= 0) break
    shown.push({ ...hunk, lines: hunk.lines.slice(0, left) })
    left -= hunk.lines.length
  }
  return shown
}

/** The changed lines, with the ones around them. */
function Diff({ hunks, onOpenAt }: { hunks: DiffHunk[]; onOpenAt?: (line: number) => void }) {
  const [all, setAll] = useState(false)
  const total = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0)
  const shown = all ? hunks : firstLines(hunks, LINES)
  return (
    <div className="font-mono text-[12px] leading-5 [tab-size:2] select-text">
      {shown.map((hunk) => (
        <section key={hunk.line} className="[contain-intrinsic-size:auto_300px] [content-visibility:auto]">
          <button
            type="button"
            disabled={!onOpenAt}
            title={onOpenAt && 'Open here in your editor'}
            onClick={() => onOpenAt?.(hunk.line)}
            className="block w-full bg-tray px-3 py-0.5 text-left text-[11.5px] text-fg-subtle select-none enabled:hover:text-foreground"
          >
            Line {hunk.line}
          </button>
          {hunk.lines.map((line, index) => (
            <div key={index} className={cx('flex', COLORS[line.kind])}>
              <span className="w-10 shrink-0 pr-2 text-right text-fg-faint tabular-nums select-none">{line.now ?? line.old}</span>
              <span className="w-4 shrink-0 text-fg-subtle select-none">{line.kind === 'gone' ? '−' : line.kind === 'new' ? '+' : ''}</span>
              <span className="min-w-0 flex-1 pr-2 [overflow-wrap:anywhere] whitespace-pre-wrap">{line.text || ' '}</span>
            </div>
          ))}
        </section>
      ))}
      {total > LINES && !all && (
        <div className="flex justify-center py-2">
          <Button size="xs" onClick={() => setAll(true)}>
            Show all {total.toLocaleString()} lines
          </Button>
        </div>
      )}
    </div>
  )
}

const Note = ({ children }: { children: ReactNode }) => <p className="px-6 py-5 text-center text-[12.5px] text-fg-muted">{children}</p>
