import { useQueryClient } from '@tanstack/react-query'
import { IconCheck, IconCode } from '@/icons'
import { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import type { Editor } from '@/lib/desktop'
import { browseForEditor, chooseEditor, useEditors } from '@/lib/openWith'

export const EditorIcon = ({ editor }: { editor: Editor | null }) =>
  editor?.icon ? <img src={editor.icon} alt="" draggable={false} className="size-4 shrink-0" /> : <IconCode className="size-4 shrink-0" />

/** A menu's rows to pick the editor files open in (the desktop app). */
export function EditorItems({ onPicked }: { onPicked?: () => void }) {
  const queryClient = useQueryClient()
  const { editors, current } = useEditors()
  return (
    <>
      {editors.map((editor) => (
        <MenuItem
          key={editor.id}
          icon={<EditorIcon editor={editor} />}
          hint={editor.id === current?.id ? <IconCheck className="size-3.5" /> : undefined}
          onSelect={() => void chooseEditor(queryClient, editor.id).then(onPicked)}
        >
          {editor.name}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem onSelect={() => void browseForEditor(queryClient).then((picked) => picked && onPicked?.())}>Other app…</MenuItem>
    </>
  )
}
