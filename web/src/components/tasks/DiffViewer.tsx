import { isAxiosError } from 'axios'
import CodeSkeleton from '@/components/tasks/CodeSkeleton'
import { lazy, Suspense, useEffect, useState } from 'react'
import { IconFile, IconSave } from '@/icons'
import { Breadcrumbs } from '@/components/tasks/fileBits'
import { useEditorActions } from '@/components/tasks/editorActions'
import Button from '@/components/ui/Button'
import Segmented from '@/components/ui/Segmented'
import { useFileDraft } from '@/hooks/useFileDraft'
import { useGitFile, useSaveTaskFile, useTaskFile } from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import type { DiffSide } from '@/lib/gitStatus'
import { toast } from '@/lib/toast'

const DiffCodeEditor = lazy(() => import('@/components/tasks/DiffCodeEditor'))

/**
 * A changed file as Source Control shows it: "working" is the
 * staged version (or the last commit) against the file now, which you can
 * edit and save; "staged" is the last commit against what's staged.
 */
export default function DiffViewer({
  taskId,
  path,
  side,
  readOnly,
  active,
  onDirtyChange,
  onOpenFile,
}: {
  taskId: string
  path: string
  side: DiffSide
  readOnly: boolean
  active: boolean
  onDirtyChange: (dirty: boolean) => void
  onOpenFile: (path: string) => void
}) {
  const actions = useEditorActions()
  const working = side === 'working'
  const original = useGitFile(taskId, path, working ? 'index' : 'HEAD')
  const staged = useGitFile(taskId, path, 'index', !working)
  const file = useTaskFile(taskId, working ? path : null)
  const save = useSaveTaskFile(taskId)
  const [sideBySide, setSideBySide] = useState(true)

  // A deleted file isn't on disk: its new side is empty.
  const gone = working && file.isError && isAxiosError(file.error) && file.error.response?.status === 404
  const right = working ? (gone ? { content: '' } : file.data) : staged.data && { ...staged.data, content: staged.data.content ?? '' }
  const saved = right?.content ?? null
  const { draft, onEdit, dropDraft } = useFileDraft(saved)
  const dirty = draft !== null && saved !== null && draft !== saved
  const editable = working && !gone && !readOnly

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  const onSave = async () => {
    if (!dirty || !editable || save.isPending || draft === null) return
    try {
      await save.mutateAsync({ path, content: draft })
      dropDraft()
      toast.success('Saved', { description: path })
    } catch (error) {
      toast.error("Couldn't save", { description: apiErrorMessage(error) })
    }
  }

  const loading = original.isLoading || (working ? file.isLoading : staged.isLoading)
  const failure = original.error ?? (working ? (gone ? null : file.error) : staged.error)
  const left = original.data
  const unshowable =
    left?.binary ||
    left?.tooLarge ||
    (working && file.data && (file.data.content === null || file.data.tooLarge)) ||
    (!working && (staged.data?.binary || staged.data?.tooLarge))

  return (
    <div className="flex h-full flex-col">
      <div className="mt-1.5 flex h-[30px] shrink-0 items-center gap-2 px-3 text-[12px] text-fg-subtle">
        <Breadcrumbs path={path} suffix={working ? ' (Working Tree)' : ' (Index)'} />
        {working && readOnly && (
          <span className="shrink-0" title="The agent is working on this repo">
            Read-only
          </span>
        )}
        <span className="flex-1" />
        {dirty && (
          <>
            <Button variant="ghost" size="xs" onClick={() => dropDraft()} disabled={save.isPending}>
              Revert
            </Button>
            <Button variant="primary" size="xs" icon={<IconSave />} onClick={onSave} loading={save.isPending} title="Save (⌘S)">
              Save
            </Button>
          </>
        )}
        <Segmented
          label="Diff layout"
          role="tablist"
          size="sm"
          className="h-7! p-0.5! [&_button]:text-[12.5px]"
          value={sideBySide ? 'split' : 'inline'}
          onChange={(value) => setSideBySide(value === 'split')}
          options={[
            { value: 'split', label: 'Side by side' },
            { value: 'inline', label: 'Inline' },
          ]}
        />
        {!gone && (
          <button
            type="button"
            onClick={() => onOpenFile(path)}
            title="Open File"
            aria-label="Open File"
            className="btn btn-ghost btn-xs btn-icon"
          >
            <IconFile className="size-3.5" />
          </button>
        )}
        {actions}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {loading ? (
          <CodeSkeleton split={sideBySide} />
        ) : failure ? (
          <Note>{apiErrorMessage(failure, "Couldn't load the changes.")}</Note>
        ) : unshowable ? (
          <Note>This file is binary or too large to compare here.</Note>
        ) : (
          <Suspense fallback={<CodeSkeleton split={sideBySide} />}>
            <DiffCodeEditor
              path={path}
              original={left?.content ?? ''}
              modified={draft ?? saved ?? ''}
              readOnly={!editable}
              sideBySide={sideBySide}
              active={active}
              onChange={onEdit}
              onSave={onSave}
            />
          </Suspense>
        )}
      </div>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-6 py-12 text-center text-[13px] text-fg-muted">{children}</p>
}
