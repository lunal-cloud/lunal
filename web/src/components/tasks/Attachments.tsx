import { BLOB_GC_MS } from '@/lib/blobQueries'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconClose, IconFile, IconImage } from '@/icons'
import api from '@/lib/api'
import { toast } from '@/lib/toast'
import { cx } from '@/components/ui/cx'
import ImageViewer from '@/components/ui/ImageViewer'
import { formatBytes } from '@/lib/formatBytes'

/** What a prompt can carry: the server's limits. */
const MAX_ATTACHMENTS = 10
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 10 * 1024 * 1024

/** A file picked for the next prompt. */
export interface Attachment {
  id: string
  file: File
  /** A thumbnail, for pictures. */
  preview: string | null
}

/** A sent file, as the server lists it on a message. */
export interface AttachmentInfo {
  id: string
  name: string
  mime: string
  size: number
  /** A picture still on its way: its local thumbnail, until the server's copy arrives. */
  preview?: string
}

/** What goes in the request body. */
export interface AttachmentPayload {
  name: string
  mime: string
  base64: string
}

const isImage = (mime: string) => mime.startsWith('image/')

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

/** A pasted picture has no name worth keeping ("image.png"): it gets one that says when. */
const named = (file: File) => {
  if (file.name && file.name !== 'image.png') return file
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  return new File([file], `pasted-${stamp}.${ext}`, { type: file.type })
}

/** The files picked for the next prompt, within the server's limits. */
export function useAttachments() {
  const [items, setItems] = useState<Attachment[]>([])
  const itemsRef = useRef(items)
  useLayoutEffect(() => {
    itemsRef.current = items
  }, [items])

  // Thumbnails are let go when their file is.
  useEffect(() => () => itemsRef.current.forEach((item) => item.preview && URL.revokeObjectURL(item.preview)), [])

  const add = useCallback((files: File[]) => {
    const current = itemsRef.current
    let total = current.reduce((sum, item) => sum + item.file.size, 0)
    const next: Attachment[] = []
    for (const raw of files) {
      const file = named(raw)
      if (current.length + next.length >= MAX_ATTACHMENTS) {
        toast.error(`Up to ${MAX_ATTACHMENTS} files at a time`)
        break
      }
      if (file.size > MAX_FILE_BYTES) {
        toast.error(`${file.name} is too big`, { description: 'Each file can be up to 5 MB.' })
        continue
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        toast.error(`${file.name} didn't fit`, { description: 'Files can be up to 10 MB together.' })
        continue
      }
      total += file.size
      next.push({ id: crypto.randomUUID(), file, preview: isImage(file.type) ? URL.createObjectURL(file) : null })
    }
    if (next.length) setItems((all) => [...all, ...next])
  }, [])

  const remove = useCallback((id: string) => {
    setItems((all) => {
      const gone = all.find((item) => item.id === id)
      if (gone?.preview) URL.revokeObjectURL(gone.preview)
      return all.filter((item) => item.id !== id)
    })
  }, [])

  const clear = useCallback(() => {
    itemsRef.current.forEach((item) => item.preview && URL.revokeObjectURL(item.preview))
    setItems([])
  }, [])

  /** Takes the files out for sending (they're cleared); `restore` puts them back if the send fails. */
  const take = useCallback(async () => {
    const taken = itemsRef.current
    const payload: AttachmentPayload[] = await Promise.all(
      taken.map(async (item) => ({
        name: item.file.name,
        mime: item.file.type || 'application/octet-stream',
        base64: await toBase64(item.file),
      })),
    )
    setItems([])
    const restore = () => setItems((all) => [...taken, ...all])
    return {
      payload,
      info: taken.map((item) => ({
        id: item.id,
        name: item.file.name,
        mime: item.file.type,
        size: item.file.size,
        preview: item.preview ?? undefined,
      })),
      restore,
    }
  }, [])

  return { items, add, remove, clear, take }
}

export type AttachmentsState = ReturnType<typeof useAttachments>

/** The files picked for the next prompt, above the text. */
export function AttachmentTray({ items, onRemove }: { items: Attachment[]; onRemove: (id: string) => void }) {
  if (!items.length) return null
  return (
    <ul className="flex flex-wrap gap-2 px-3 pt-3">
      {items.map((item) => (
        <li key={item.id} className="group relative">
          {item.preview ? (
            <img
              src={item.preview}
              alt={item.file.name}
              title={item.file.name}
              className="size-14 rounded-[10px] object-cover shadow-[inset_0_0_0_1px_var(--border)] ring-1 ring-border"
            />
          ) : (
            <FileChip name={item.file.name} size={item.file.size} />
          )}
          <button
            type="button"
            aria-label={`Remove ${item.file.name}`}
            onClick={() => onRemove(item.id)}
            className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-surface text-fg-muted opacity-0 shadow-card transition-opacity group-hover:opacity-100 touch:opacity-100 hover:text-foreground focus-visible:opacity-100"
          >
            <IconClose className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  )
}

function FileChip({ name, size, mime, className }: { name: string; size: number; mime?: string; className?: string }) {
  return (
    <div className={cx('flex h-14 max-w-56 items-center gap-2.5 rounded-[10px] bg-wash px-3 ring-1 ring-border', className)}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface text-fg-subtle [&>svg]:size-4">
        {mime && isImage(mime) ? <IconImage /> : <IconFile />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[13px] font-medium">{name}</span>
        <span className="text-[11.5px] text-fg-subtle">{formatBytes(size)}</span>
      </span>
    </div>
  )
}

/** A sent message's files, under its text. */
/** A sent picture's bytes, as a local URL: fetched with the session (an <img> can't send it), kept a while after it's last shown. */
const useAttachmentUrl = (taskId: string, file: AttachmentInfo) =>
  useQuery({
    queryKey: ['attachment', taskId, file.id],
    queryFn: async () =>
      URL.createObjectURL((await api.get(`/tasks/${taskId}/attachments/${file.id}`, { responseType: 'blob' })).data as Blob),
    enabled: !file.preview,
    staleTime: Infinity,
    gcTime: BLOB_GC_MS,
  })

/** A sent picture, as itself: no name or size. Opens full size in a new tab. */
function SentImage({ taskId, file, small }: { taskId: string; file: AttachmentInfo; small?: boolean }) {
  const fetched = useAttachmentUrl(taskId, file)
  const url = file.preview ?? fetched.data
  const [zoomed, setZoomed] = useState(false)
  return url ? (
    <>
      <button
        type="button"
        onClick={() => setZoomed(true)}
        title={file.name}
        aria-label={`View ${file.name}`}
        className="block cursor-zoom-in overflow-hidden rounded-[12px] ring-1 ring-border"
      >
        <img src={url} alt={file.name} className={cx('block w-auto object-cover', small ? 'h-16 max-w-32' : 'h-40 max-w-64')} />
      </button>
      <ImageViewer src={url} alt={file.name} open={zoomed} onClose={() => setZoomed(false)} />
    </>
  ) : (
    <div aria-label={file.name} className={cx('animate-pulse rounded-[12px] bg-wash ring-1 ring-border', small ? 'size-16' : 'size-40')} />
  )
}

/** A sent message's files, above its text: pictures as thumbnails, other files as chips. */
export function SentAttachments({ taskId, files, small }: { taskId: string; files: AttachmentInfo[] | undefined; small?: boolean }) {
  if (!files?.length) return null
  return (
    <ul className="flex flex-wrap justify-end gap-2">
      {files.map((file) => (
        <li key={file.id}>
          {isImage(file.mime) ? (
            <SentImage taskId={taskId} file={file} small={small} />
          ) : (
            <FileChip name={file.name} size={file.size} mime={file.mime} className="h-12" />
          )}
        </li>
      ))}
    </ul>
  )
}
