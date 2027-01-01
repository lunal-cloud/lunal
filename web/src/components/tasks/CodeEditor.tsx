import Editor from '@monaco-editor/react'
import CodeSkeleton from '@/components/tasks/CodeSkeleton'
import { useTheme } from 'next-themes'
import { useEffect, useMemo, useRef } from 'react'
import type { Reveal } from '@/hooks/useEditorTabs'
import { addCommands, letGo, publishStatus, revealIn, useViewOptions } from '@/lib/editorCommands'
import { editorModelPath } from '@/lib/editorDraft'
import { setActiveEditor } from '@/lib/editorState'
import { EDITOR_OPTIONS, languageFor, monaco } from '@/lib/monaco'

/**
 * The Monaco editor for one file. Default export so it can be
 * lazy-loaded: Monaco is a few MB.
 */
export default function CodeEditor({
  taskId,
  path,
  value,
  readOnly,
  active,
  reveal,
  onChange,
  onSave,
}: {
  taskId: string
  path: string
  value: string
  readOnly: boolean
  /** Its tab is the one showing. */
  active: boolean
  reveal?: Reveal
  onChange: (value: string) => void
  onSave: () => void
}) {
  const { resolvedTheme } = useTheme()
  const view = useViewOptions()
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  // Monaco binds the command once; keep it pointing at the latest handler.
  const saveRef = useRef(onSave)
  const revealRef = useRef(reveal)
  useEffect(() => {
    saveRef.current = onSave
  }, [onSave])

  // Showing its tab: it's the editor the status bar describes.
  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    if (active) {
      setActiveEditor(editor)
      publishStatus(editor)
      return
    }
    letGo(editor)
  }, [active])
  useEffect(() => () => letGo(editorRef.current), [])

  // A new search result to show.
  useEffect(() => {
    revealRef.current = reveal
    if (reveal && editorRef.current) revealIn(editorRef.current, reveal)
  }, [reveal])

  const options = useMemo(() => ({ ...EDITOR_OPTIONS, ...view, readOnly }), [view, readOnly])

  return (
    <Editor
      // A model per task and file, so two tasks with the same path don't share undo history.
      path={editorModelPath(taskId, path)}
      language={languageFor(path)}
      value={value}
      theme={resolvedTheme === 'dark' ? 'lunal-dark' : 'lunal-light'}
      onChange={(next) => onChange(next ?? '')}
      onMount={(editor) => {
        editorRef.current = editor
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current())
        addCommands(editor)
        if (revealRef.current) revealIn(editor, revealRef.current)
        else if (active) editor.focus()
        if (active) {
          setActiveEditor(editor)
          publishStatus(editor)
        }
      }}
      loading={<CodeSkeleton />}
      options={options}
    />
  )
}
