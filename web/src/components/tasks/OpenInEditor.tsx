import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { IconChevronDown } from '@/icons'
import { EditorIcon, EditorItems } from '@/components/tasks/EditorItems'
import { buttonClass } from '@/components/ui/classes'
import Menu from '@/components/ui/Menu'
import Spinner from '@/components/ui/Spinner'
import type { Task } from '@/hooks/useTasks'
import { openChangesInEditor, useEditors } from '@/lib/openWith'

/** The desktop app: opens the task's changed files in the user's editor. The arrow picks another one, and opens them there. */
export default function OpenInEditor({ task }: { task: Task }) {
  const queryClient = useQueryClient()
  const { current } = useEditors()
  const [busy, setBusy] = useState(false)
  const disabled = busy || !task.sandbox?.workPath
  const open = async () => {
    setBusy(true)
    await openChangesInEditor(queryClient, task.id)
    setBusy(false)
  }
  if (!current) return null

  return (
    <div className="flex shrink-0">
      <button
        type="button"
        onClick={() => void open()}
        disabled={disabled}
        title={task.sandbox?.workPath ? `Open the changed files in ${current.name}` : 'Files can be opened once the agent clones the repo'}
        aria-label={`Open in ${current.name}`}
        className={buttonClass({ size: 'sm', className: 'rounded-r-none! px-2.5!' })}
      >
        {busy ? <Spinner className="size-4" /> : <EditorIcon editor={current} />}
        {/* Just the icon in a narrow panel. */}
        <span className="hidden max-w-40 truncate @md:inline">Open in {current.name}</span>
      </button>
      <Menu
        width="w-52"
        trigger={(props) => (
          <button
            type="button"
            {...props}
            disabled={disabled}
            title="Open in another editor"
            aria-label="Open in another editor"
            className={buttonClass({ size: 'sm', className: '-ml-px rounded-l-none! px-1.5!' })}
          >
            <IconChevronDown className="size-3.5!" />
          </button>
        )}
      >
        <EditorItems onPicked={() => void open()} />
      </Menu>
    </div>
  )
}
