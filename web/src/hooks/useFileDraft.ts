import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/**
 * A file's unsaved edits: null while the editor's text is the file's. So when the file is
 * loaded again, edits stay, and text nobody changed (or changed back) follows the file.
 */
export function useFileDraft(saved: string | null) {
  const [draft, setDraft] = useState<string | null>(null)
  const savedRef = useRef(saved)
  // Before the editor takes the new text (in an effect), which it reports as a change.
  useLayoutEffect(() => {
    savedRef.current = saved
  }, [saved])
  const onEdit = useCallback((text: string) => setDraft(text === savedRef.current ? null : text), [])
  const dropDraft = useCallback(() => setDraft(null), [])
  return { draft, onEdit, dropDraft }
}
