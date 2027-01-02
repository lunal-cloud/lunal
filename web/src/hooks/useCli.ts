import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'

/** A terminal signed in with `lunal`. */
export interface CliSession {
  id: string
  name: string
  lastUsedAt: string
  createdAt: string
}

const SESSIONS_KEY = ['cli-sessions'] as const

/** The terminal waiting behind a code, to compare before letting it in. */
export const useCliLogin = (code: string) =>
  useQuery({
    queryKey: ['cli-login', code],
    queryFn: async () => (await api.get('/cli/login', { params: { code } })).data.data as { code: string; name: string; createdAt: string },
    enabled: !!code,
    retry: false,
    // Once answered it's gone: looking again would only say so.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })

export const useAnswerCliLogin = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: { code: string; allow: boolean }) => api.post('/cli/login/answer', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SESSIONS_KEY }),
  })
}

export const useCliSessions = () =>
  useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: async () => (await api.get('/cli/sessions')).data.data as CliSession[],
  })

export const useEndCliSession = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => api.delete(`/cli/sessions/${id}`),
    // Gone at once; back if the server refuses.
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: SESSIONS_KEY })
      const previous = queryClient.getQueryData<CliSession[]>(SESSIONS_KEY)
      queryClient.setQueryData<CliSession[]>(SESSIONS_KEY, (list) => list?.filter((session) => session.id !== id))
      return previous
    },
    onError: (_error, _id, previous) => queryClient.setQueryData(SESSIONS_KEY, previous),
  })
}
