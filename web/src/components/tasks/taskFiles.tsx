import { createContext, useContext, useEffect, useMemo, useState, type ComponentProps } from 'react'
import ImageViewer from '@/components/ui/ImageViewer'
import { useTaskFile } from '@/hooks/useTasks'
import { IconImage } from '@/icons'
import { desktop } from '@/lib/desktop'

/**
 * The task a reply belongs to, given by the task page: lets a picture the
 * agent made in the sandbox (`![chart](out/chart.png)`) show in the chat, read
 * through the task's files, and open in the editor when clicked (large over
 * the page in the desktop app, which has no editor).
 */
export interface TaskFiles {
  taskId: string
  /** The repo folder in the sandbox; file paths are relative to it. */
  root: string | null | undefined
  /** Opens a file (relative to the root) in the editor. */
  open: (path: string) => void
}

export const TaskFilesContext = createContext<TaskFiles | null>(null)

/** A web address the browser can load itself. */
const isWebUrl = (src: string) => /^(https?:|data:|blob:)/i.test(src)

/** A picture's address as a path relative to the repo, or null if it's outside it. */
export const repoPathOf = (src: string, root: string | null | undefined) => {
  let path = src.replace(/^file:\/\//i, '').split(/[?#]/)[0]!
  try {
    path = decodeURI(path)
  } catch {
    // Keep it as written.
  }
  if (path.startsWith('/')) {
    const base = root?.replace(/\/+$/, '')
    if (!base || !path.startsWith(`${base}/`)) return null
    path = path.slice(base.length + 1)
  }
  path = path.replace(/^(\.\/)+/, '')
  return path && !path.split('/').includes('..') ? path : null
}

/** An image in an agent reply: web addresses as they are, sandbox files read through the task. */
export function MarkdownImage({ node: _node, src, alt, ...props }: ComponentProps<'img'> & { node?: unknown }) {
  const files = useContext(TaskFilesContext)
  const address = typeof src === 'string' ? src : ''
  if (!files || !address || isWebUrl(address)) return <img {...props} src={address || undefined} alt={alt ?? ''} />
  const path = repoPathOf(address, files.root)
  if (!path) return <Missing label={alt || address} />
  return <SandboxImage files={files} path={path} alt={alt ?? ''} />
}

function SandboxImage({ files, path, alt }: { files: TaskFiles; path: string; alt: string }) {
  const file = useTaskFile(files.taskId, path)
  const [large, setLarge] = useState(false)
  const data = file.data
  const url = useMemo(() => {
    if (!data?.base64 || data.kind !== 'image') return null
    const bytes = Uint8Array.from(atob(data.base64), (char) => char.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes], { type: data.mime ?? 'application/octet-stream' }))
  }, [data])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])

  if (file.isPending) return <span className="my-2 block h-40 w-64 max-w-full animate-pulse rounded-[10px] bg-wash-strong" />
  if (!url) return <Missing label={alt || path} />
  return (
    <>
      <button
        type="button"
        title={`Open ${path}`}
        onClick={() => (desktop ? setLarge(true) : files.open(path))}
        className="my-2 block max-w-full cursor-zoom-in"
      >
        <img src={url} alt={alt} className="block max-h-96 max-w-full rounded-[10px] shadow-control" />
      </button>
      {desktop && <ImageViewer src={url} alt={alt || path} open={large} onClose={() => setLarge(false)} />}
    </>
  )
}

/** In place of a picture that can't be shown: its name, so the reply still reads. */
function Missing({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-wash px-1.5 py-0.5 align-middle text-[13px] text-fg-muted">
      <IconImage className="size-3.5" />
      {label}
    </span>
  )
}
