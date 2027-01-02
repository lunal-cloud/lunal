import { BLOB_GC_MS } from '@/lib/blobQueries'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'

export interface Settings {
  /** Minutes a task's sandbox may sit idle before it pauses. */
  sandboxIdleMinutes: number
  /** Days a paused sandbox is kept after its last use before it's deleted. */
  sandboxDeleteDays: number
  /** Lunal may use the sandbox provider before a task asks for it, so tasks start faster. */
  prepareAhead: boolean
  /** Work is saved before an unused sandbox is deleted, and restored on the next message. */
  snapshotsEnabled: boolean
  /** What new tasks start with. Null = the first agent key / the agent's default. */
  defaults: {
    agentCredentialId: string | null
    model: string | null
    effort: string | null
    /** The sandbox key and machine size new tasks start with. */
    sandboxCredentialId: string | null
    size: string | null
  }
  limits: Record<'sandboxIdleMinutes' | 'sandboxDeleteDays', { min: number; max: number }>
  /** The new task page's picture, by id, or null. */
  backgroundImage: string | null
  /** Pictures can be uploaded on this server. */
  uploadsEnabled: boolean
  /** Keyboard shortcuts changed from their defaults: command id → its keys (none: an empty list). */
  keybindings: Record<string, string[]>
  /** What new work branches start with, before words from the task's first message ("" = nothing). */
  branchPrefix: string
}

const SETTINGS_KEY = ['settings'] as const

export const useSettings = () =>
  useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: async () => (await api.get('/settings')).data.data as Settings,
  })

export const useUpdateSettings = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (
      input: Partial<Pick<Settings, 'sandboxIdleMinutes' | 'sandboxDeleteDays' | 'prepareAhead' | 'keybindings' | 'branchPrefix'>> & {
        defaults?: Partial<Settings['defaults']>
      },
    ) => (await api.patch('/settings', input)).data.data as Settings,
    // Shown at once, put back if the server refuses.
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: SETTINGS_KEY })
      const previous = queryClient.getQueryData<Settings>(SETTINGS_KEY)
      queryClient.setQueryData<Settings>(SETTINGS_KEY, (settings) =>
        settings ? { ...settings, ...input, defaults: { ...settings.defaults, ...input.defaults } } : settings,
      )
      return previous
    },
    onError: (_error, _input, previous) => queryClient.setQueryData(SETTINGS_KEY, previous),
    onSuccess: (settings) => queryClient.setQueryData(SETTINGS_KEY, settings),
  })
}

/** Pictures over this are shrunk before upload: plenty for a full screen, small to store. */
const MAX_SIDE = 2560

/** The picture as WebP, at most MAX_SIDE across, without its metadata (camera, place). */
const shrink = async (file: File): Promise<Blob> => {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86))
  if (!blob) throw new Error("Couldn't read that picture.")
  return blob
}

export const useUploadBackground = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (file: File) => {
      const blob = await shrink(file)
      return (await api.put('/settings/background-image', blob, { headers: { 'Content-Type': blob.type }, timeout: 60_000 })).data
        .data as Settings
    },
    onSuccess: (settings) => queryClient.setQueryData(SETTINGS_KEY, settings),
  })
}

export const useRemoveBackground = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => (await api.delete('/settings/background-image')).data.data as Settings,
    onSuccess: (settings) => queryClient.setQueryData(SETTINGS_KEY, settings),
  })
}

/** The picture as a URL the page can show. Its id changes with each upload, so one fetch per picture. */
export const useBackgroundImage = (id: string | null | undefined) =>
  useQuery({
    queryKey: ['background-image', id],
    enabled: Boolean(id),
    staleTime: Infinity,
    gcTime: BLOB_GC_MS,
    queryFn: async () =>
      URL.createObjectURL((await api.get(`/settings/background-image/${id}`, { responseType: 'blob', timeout: 60_000 })).data as Blob),
  })
