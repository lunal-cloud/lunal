import { randomUUID } from 'expo-crypto'
import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import { useCallback, useRef, useState } from 'react'
import { Platform } from 'react-native'
import { notify } from '@/lib/feedback'

/** What a prompt can carry: the server's limits. */
const MAX_ATTACHMENTS = 10
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 10 * 1024 * 1024
export const ATTACHMENT_LIMITS = `Up to ${MAX_ATTACHMENTS} files, ${MAX_FILE_BYTES / 1024 / 1024} MB each, ${MAX_TOTAL_BYTES / 1024 / 1024} MB together`

/** A file picked for the next prompt. */
export interface Attachment {
  id: string
  uri: string
  name: string
  mime: string
  size: number
}

/** A sent file, as the server lists it on a message. */
export interface AttachmentInfo {
  id: string
  name: string
  mime: string
  size: number
  /** A picture still on its way: its local copy, until the server's arrives. */
  preview?: string
}

/** What goes in the request body. */
export interface AttachmentPayload {
  name: string
  mime: string
  base64: string
}

export const isImage = (mime: string) => mime.startsWith('image/')

export { formatBytes } from './formatBytes'

/** Read only when it's sent, so picking a big file doesn't hold it in memory. */
const toBase64 = async (uri: string): Promise<string> => {
  if (Platform.OS !== 'web') return new File(uri).base64()
  const blob = await (await fetch(uri)).blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

const sizeOf = (uri: string) => {
  try {
    return Platform.OS === 'web' ? 0 : (new File(uri).size ?? 0)
  } catch {
    return 0
  }
}

type Picked = { uri: string; name?: string | null; mime?: string | null; size?: number | null }

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')

/** The files picked for the next prompt, within the server's limits. */
export function useAttachments() {
  const [items, setItems] = useState<Attachment[]>([])
  const itemsRef = useRef(items)
  const update = useCallback((next: Attachment[]) => {
    itemsRef.current = next
    setItems(next)
  }, [])

  const add = useCallback(
    (picked: Picked[]) => {
      const current = itemsRef.current
      let total = current.reduce((sum, item) => sum + item.size, 0)
      const next: Attachment[] = []
      const problems: string[] = []
      for (const file of picked) {
        const mime = file.mime || 'application/octet-stream'
        const name = file.name || `photo-${stamp()}.${mime.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'}`
        const size = file.size || sizeOf(file.uri)
        if (current.length + next.length >= MAX_ATTACHMENTS) {
          problems.push(`Up to ${MAX_ATTACHMENTS} files at a time.`)
          break
        }
        if (size > MAX_FILE_BYTES) {
          problems.push(`${name} is too big. Each file can be up to 5 MB.`)
          continue
        }
        if (total + size > MAX_TOTAL_BYTES) {
          problems.push(`${name} didn't fit. Files can be up to 10 MB together.`)
          continue
        }
        total += size
        next.push({ id: randomUUID(), uri: file.uri, name, mime, size })
      }
      if (next.length) update([...current, ...next])
      if (problems.length) notify('Some files were left out', problems.join('\n'))
    },
    [update],
  )

  /** Photos come back as JPEG, a little compressed: a camera shot is otherwise over the limit by itself. */
  const photos = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: MAX_ATTACHMENTS,
      quality: 0.8,
    })
    if (!result.canceled) add(result.assets.map((a) => ({ uri: a.uri, name: a.fileName, mime: a.mimeType, size: a.fileSize })))
  }, [add])

  const camera = useCallback(async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync()
    if (!permission.granted) return notify('Lunal can’t use the camera', 'Allow it in your phone’s settings to take a photo here.')
    const result = await ImagePicker.launchCameraAsync({ quality: 0.7 })
    if (!result.canceled) add(result.assets.map((a) => ({ uri: a.uri, name: a.fileName, mime: a.mimeType, size: a.fileSize })))
  }, [add])

  const files = useCallback(async () => {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
    if (!result.canceled) add(result.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType, size: a.size })))
  }, [add])

  const remove = useCallback((id: string) => update(itemsRef.current.filter((item) => item.id !== id)), [update])

  /** Takes the files out for sending (they're cleared); `restore` puts them back if the send fails. */
  const take = useCallback(async () => {
    const taken = itemsRef.current
    const payload: AttachmentPayload[] = await Promise.all(
      taken.map(async (item) => ({ name: item.name, mime: item.mime, base64: await toBase64(item.uri) })),
    )
    update([])
    const info: AttachmentInfo[] = taken.map((item) => ({
      id: item.id,
      name: item.name,
      mime: item.mime,
      size: item.size,
      preview: isImage(item.mime) ? item.uri : undefined,
    }))
    return { payload, info, restore: () => update([...taken, ...itemsRef.current]) }
  }, [update])

  return { items, photos, camera, files, remove, take }
}

export type AttachmentsState = ReturnType<typeof useAttachments>
