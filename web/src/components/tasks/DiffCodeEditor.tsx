import { DiffEditor } from '@monaco-editor/react'
import CodeSkeleton from '@/components/tasks/CodeSkeleton'
import { useTheme } from 'next-themes'
import { useEffect, useId, useMemo, useRef } from 'react'
import { addCommands, letGo, publishStatus, useViewOptions } from '@/lib/editorCommands'
import { setActiveEditor } from '@/lib/editorState'
import { EDITOR_OPTIONS, languageFor, monaco } from '@/lib/monaco'

/**
 * Monaco's diff editor: the old version on the left (read-only),
 * the new one on the right, editable unless `readOnly`. Default export so it
 * can be lazy-loaded.
 */
export default function DiffCodeEditor({
  path,
  original,
  modified,
  readOnly,
  sideBySide,
  active,
  onChange,
  onSave,
}: {
  path: string
  original: string
  /** The right side, with any unsaved edits; changes come back through onChange. */
  modified: string
  readOnly: boolean
  sideBySide: boolean
  active: boolean
  onChange: (value: string) => void
  onSave: () => void
}) {
  const { resolvedTheme } = useTheme()
  const view = useViewOptions()
  const id = useId()
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  // Monaco binds these once; keep them pointing at the latest handlers.
  const handlers = useRef({ onChange, onSave })
  useEffect(() => {
    handlers.current = { onChange, onSave }
  }, [onChange, onSave])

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

  // The models are kept past the editor (disposing them first makes Monaco
  // throw) and thrown away once it's gone.
  useEffect(
    () => () => {
      letGo(editorRef.current?.getModifiedEditor() ?? null)
      const models = editorRef.current?.getModel()
      setTimeout(() => {
        models?.original.dispose()
        models?.modified.dispose()
      })
    },
    [],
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
      originalModelPath={`diff-original://${id}/${path}`}
      modifiedModelPath={`diff-modified://${id}/${path}`}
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
      loading={<CodeSkeleton split={sideBySide} />}
      options={options}
    />
  )
}
