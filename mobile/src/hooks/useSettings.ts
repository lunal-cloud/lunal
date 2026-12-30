import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'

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
    sandboxCredentialId: string | null
    size: string | null
  }
  limits: Record<'sandboxIdleMinutes' | 'sandboxDeleteDays', { min: number; max: number }>
  /** What new work branches start with ("" = nothing). */
  branchPrefix: string
}

const SETTINGS_KEY = ['settings'] as const

export const useSettings = () => useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api.get<Settings>('/settings') })

export const useUpdateSettings = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (
      input: Partial<Pick<Settings, 'sandboxIdleMinutes' | 'sandboxDeleteDays' | 'prepareAhead' | 'branchPrefix'>> & {
        defaults?: Partial<Settings['defaults']>
      },
    ) => api.patch<Settings>('/settings', input),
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
