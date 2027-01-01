import { DiffEditor } from '@monaco-editor/react'
import CodeSkeleton from '@/components/tasks/CodeSkeleton'
import { useTheme } from 'next-themes'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { addCommands, letGo, publishStatus, useViewOptions } from '@/lib/editorCommands'
import { diffModelPaths } from '@/lib/editorDraft'
import { setActiveEditor } from '@/lib/editorState'
import { EDITOR_OPTIONS, languageFor, monaco } from '@/lib/monaco'

/**
 * Monaco's diff editor: the old version on the left (read-only),
 * the new one on the right, editable unless `readOnly`. Default export so it
 * can be lazy-loaded.
 */
let nextViewId = 0

export default function DiffCodeEditor({
  taskId,
  path,
  side,
  original,
  modified,
  readOnly,
  sideBySide,
  active,
  onChange,
  onSave,
}: {
  taskId: string
  path: string
  /** Which diff view: working tree and staged of the same file are separate models. */
  side: string
  original: string
  /** The right side as shown (live draft while editing, else saved); edits come back through onChange. */
  modified: string
  readOnly: boolean
  sideBySide: boolean
  active: boolean
  onChange: (value: string) => void
  onSave: () => void
}) {
  const { resolvedTheme } = useTheme()
  const view = useViewOptions()
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  // Unique per mount: a remounted editor never reuses models an earlier mount's delayed dispose still owns.
  const [viewId] = useState(() => String(++nextViewId))
  // Monaco binds these once; update in a layout effect before child passive model effects fire.
  const handlers = useRef({ onChange, onSave })
  useLayoutEffect(() => {
    handlers.current.onChange = onChange
    handlers.current.onSave = onSave
  })
  const models = useMemo(() => diffModelPaths(taskId, path, side, viewId), [taskId, path, side, viewId])

  useEffect(() => {
    const right = editorRef.current?.getModifiedEditor()
    if (!right) return
    if (active) {
      setActiveEditor(right)
      publishStatus(right)
      return
    }
    letGo(right)
  }, [active])

  // On unmount only: let go of the status bar's active editor. Doing this when
  // the models change would clear it while the editor is still mounted.
  useEffect(
    () => () => {
      letGo(editorRef.current?.getModifiedEditor() ?? null)
    },
    [],
  )
  // The models are kept past the editor (disposing them first makes Monaco
  // throw) and thrown away once it's gone, even if it unmounted before onMount.
  useEffect(
    () => () => {
      const current = editorRef.current?.getModel()
      const original = current?.original ?? monaco.editor.getModel(monaco.Uri.parse(models.original))
      const modified = current?.modified ?? monaco.editor.getModel(monaco.Uri.parse(models.modified))
      setTimeout(() => {
        original?.dispose()
        modified?.dispose()
      })
    },
    [models],
  )

  const options = useMemo(
    () => ({
      ...EDITOR_OPTIONS,
      ...view,
      readOnly,
      originalEditable: false,
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: true,
      renderOverviewRuler: false,
      diffWordWrap: 'off' as const,
      hideUnchangedRegions: { enabled: false },
    }),
    [view, readOnly, sideBySide],
  )

  return (
    <DiffEditor
      original={original}
      modified={modified}
      language={languageFor(path)}
      originalModelPath={models.original}
      modifiedModelPath={models.modified}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      theme={resolvedTheme === 'dark' ? 'lunal-dark' : 'lunal-light'}
      onMount={(editor) => {
        editorRef.current = editor
        const right = editor.getModifiedEditor()
        right.onDidChangeModelContent(() => handlers.current.onChange(right.getValue()))
        right.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => handlers.current.onSave())
        addCommands(right)
        if (active) {
          setActiveEditor(right)
          publishStatus(right)
        }
      }}
      loading={<CodeSkeleton />}
      options={options}
    />
  )
}
