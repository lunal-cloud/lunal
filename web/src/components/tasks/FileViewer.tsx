import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import CodeSkeleton from '@/components/tasks/CodeSkeleton'
import { IconDownload, IconFile, IconSave } from '@/icons'
import ImagePreview from '@/components/tasks/ImagePreview'
import { Breadcrumbs } from '@/components/tasks/fileBits'
import { useEditorActions } from '@/components/tasks/editorActions'
import type { Reveal } from '@/hooks/useEditorTabs'
import Markdown from '@/components/tasks/Markdown'
import Button from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/Card'
import Segmented from '@/components/ui/Segmented'
import { buttonClass } from '@/components/ui/classes'
import { useSaveTaskFile, useTaskFile, type FileContent } from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { draftAfterSave, draftFromEditor, shownDraft } from '@/lib/editorDraft'
import { formatSize } from '@/lib/format'
import { toast } from '@/lib/toast'

const isMarkdown = (path: string) => /\.(md|mdx|markdown)$/i.test(path)

/** Object URL for the file's bytes, revoked when the file changes or the viewer closes. */
function useBlobUrl(file: FileContent | undefined) {
  const url = useMemo(() => {
    if (!file) return null
    if (file.base64) {
      const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0))
      return URL.createObjectURL(new Blob([bytes], { type: file.mime ?? 'application/octet-stream' }))
    }
    if (file.content !== null) return URL.createObjectURL(new Blob([file.content], { type: 'text/plain;charset=utf-8' }))
    return null
  }, [file])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  return url
}

const CodeEditor = lazy(() => import('@/components/tasks/CodeEditor'))

/**
 * One file: Monaco for text (editable unless `readOnly`), or a preview for
 * images, PDFs, media, Markdown and SVG.
 */
export default function FileViewer({
  taskId,
  path,
  changeLabel,
  readOnly,
  active,
  reveal,
  onDirtyChange,
}: {
  taskId: string
  path: string
  /** e.g. { title: 'Modified', className: 'text-warning' } when the agent changed it. */
  changeLabel?: { title: string; className: string }
  readOnly: boolean
  /** Its tab is showing. */
  active: boolean
  reveal?: Reveal
  onDirtyChange: (dirty: boolean) => void
}) {
  const actions = useEditorActions()
  const file = useTaskFile(taskId, path)
  const save = useSaveTaskFile(taskId)
  const url = useBlobUrl(file.data)
  const editable = !!file.data && !file.data.tooLarge && file.data.content !== null
  const canToggle = editable && (file.data!.mime === 'image/svg+xml' || isMarkdown(path))
  const [mode, setMode] = useState<'preview' | 'code'>('preview')
  /** Unsaved edits; null = matches the file. */
  const [draft, setDraft] = useState<string | null>(null)
  const saved = file.data?.content ?? null
  // Latest saved text even if Monaco calls a stale render's onChange handler.
  const savedRef = useRef(saved)
  useLayoutEffect(() => {
    savedRef.current = saved
  }, [saved])
  const dirty = draft !== null && draft !== file.data?.content

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  // Browsers ask before closing the tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const onSave = async () => {
    if (!dirty || readOnly || save.isPending || draft === null) return
    const sent = draft
    const before = savedRef.current
    try {
      await save.mutateAsync({ path, content: sent })
      // Keep anything typed while the save was in flight; a failed save keeps the draft too.
      setDraft((current) => draftAfterSave(current, sent))
      toast.success('Saved', { description: path })
    } catch (error) {
      // A failed save that was typed back to the saved text leaves no ghost draft.
      setDraft((current) => (current === before ? null : current))
      toast.error("Couldn't save", { description: apiErrorMessage(error) })
    }
  }

  // The header as it will be (the path is known already), so nothing shifts when the file arrives.
  if (file.isLoading)
    return (
      <div className="flex h-full flex-col">
        <div className="mt-1.5 flex h-[30px] shrink-0 items-center gap-2 px-3 text-[12px] text-fg-subtle">
          <Breadcrumbs path={path} />
          <span className="flex-1" />
          {actions}
        </div>
        <div className="min-h-0 flex-1">
          <CodeSkeleton />
        </div>
      </div>
    )
  if (file.isError || !file.data) return <Note>{apiErrorMessage(file.error, "Couldn't open this file.")}</Note>
  const data = file.data
  const name = path.slice(path.lastIndexOf('/') + 1)
  const text = shownDraft(draft, data.content)
  const view = canToggle ? mode : data.kind === 'text' && !isMarkdown(path) ? 'code' : 'preview'

  return (
    <div className="flex h-full flex-col">
      <div className="mt-1.5 flex h-[30px] shrink-0 items-center gap-2 px-3 text-[12px] text-fg-subtle">
        <Breadcrumbs path={path} />
        {changeLabel && <span className={`shrink-0 ${changeLabel.className}`}>{changeLabel.title}</span>}
        {editable && readOnly && (
          <span className="shrink-0" title="The agent is working on this repo">
            Read-only
          </span>
        )}
        <span className="flex-1" />
        {!editable && <span className="shrink-0 tabular-nums">{formatSize(data.size)}</span>}
        {dirty && (
          <>
            <Button variant="ghost" size="xs" onClick={() => setDraft(null)} disabled={save.isPending}>
              Revert
            </Button>
            <Button
              variant="primary"
              size="xs"
              icon={<IconSave />}
              onClick={onSave}
              loading={save.isPending}
              disabled={readOnly}
              title="Save (⌘S)"
            >
              Save
            </Button>
          </>
        )}
        {canToggle && (
          <Segmented
            label="View as"
            role="tablist"
            size="sm"
            className="h-7! p-0.5! [&_button]:text-[12.5px]"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'preview', label: 'Preview' },
              { value: 'code', label: 'Code' },
            ]}
          />
        )}
        {url && !dirty && (
          <a
            href={url}
            download={name}
            title={`Download ${name}`}
            aria-label={`Download ${name}`}
            className="btn btn-ghost btn-xs btn-icon"
          >
            <IconDownload className="size-3.5" />
          </a>
        )}
        {actions}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {editable && view === 'code' ? (
          <Suspense fallback={<CodeSkeleton />}>
            <CodeEditor
              taskId={taskId}
              path={path}
              value={text}
              readOnly={readOnly}
              active={active}
              reveal={reveal}
              // While a save is pending the cache is optimistic: keep the draft so a failed save doesn't lose it.
              onChange={(next) => setDraft(draftFromEditor(next, save.isPending ? undefined : savedRef.current))}
              onSave={onSave}
            />
          </Suspense>
        ) : (
          <Preview data={data} text={text} url={url} path={path} />
        )}
      </div>
    </div>
  )
}

function Preview({ data, text, url, path }: { data: FileContent; text: string; url: string | null; path: string }) {
  if (data.tooLarge) return <Note>This file is {formatSize(data.size)}, too large to preview.</Note>

  if (data.kind === 'text') {
    return (
      <div className="mx-auto w-full max-w-3xl px-6 py-6">
        <Markdown>{text}</Markdown>
      </div>
    )
  }
  if (!url) return <Note>Nothing to show.</Note>

  switch (data.kind) {
    case 'image':
      // SVG previews the current edits too.
      return (
        <ImagePreview
          url={data.mime === 'image/svg+xml' ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` : url}
          alt={path}
        />
      )
    case 'pdf':
      return <iframe src={url} title={path} className="min-h-[70vh] w-full flex-1 bg-white" />
    case 'video':
      return (
        <div className="flex flex-1 items-center justify-center bg-black p-4">
          <video src={url} controls className="max-h-[70vh] max-w-full" />
        </div>
      )
    case 'audio':
      return (
        <div className="flex flex-1 items-center justify-center p-6">
          <audio src={url} controls className="w-full max-w-md" />
        </div>
      )
    default:
      return (
        <EmptyState icon={<IconFile />} title="Binary file" description="It can't be shown here.">
          <a href={url} download={path.slice(path.lastIndexOf('/') + 1)} className={buttonClass({ size: 'sm' })}>
            <IconDownload /> Download
          </a>
        </EmptyState>
      )
  }
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-6 py-12 text-center text-[13px] leading-5 text-balance text-fg-muted">{children}</p>
}
