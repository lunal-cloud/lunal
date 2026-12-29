import { useAuth } from '@clerk/expo'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, isAuthRejection } from '@/lib/api'

/** Core's profile of the signed-in user (GET /api/auth/me), as on web. */
export interface MeUser {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
  imageUrl: string | null
  role: 'USER' | 'ADMIN'
  createdAt: string
  onboardedAt: string | null
  heardFrom: string | null
}

export const GET_ME_QUERY_KEY = ['get-me'] as const

/** `data` is null when core refused the session (blocked or unverified account). */
export const useGetMe = () => {
  const { isLoaded, isSignedIn, userId } = useAuth()
  return useQuery({
    queryKey: [...GET_ME_QUERY_KEY, userId],
    queryFn: async () => {
      try {
        return (await api.get<MeUser>('/auth/me')) ?? null
      } catch (error) {
        if (isAuthRejection(error)) return null
        throw error
      }
    },
    enabled: isLoaded && !!isSignedIn,
    staleTime: 5 * 60 * 1000,
    retry: (failures, error) => !isAuthRejection(error) && failures < 3,
  })
}

/**
 * Deletes the account and everything it has. Its sandboxes go first, which can
 * take a while. `appleCode` (from Apple's sheet) also ends Sign in with Apple.
 */
export const useDeleteAccount = () =>
  useMutation({
    mutationFn: (appleCode?: string) => api.raw('DELETE', '/auth/me', appleCode ? { appleCode } : undefined, { timeout: 180_000 }),
  })

/** Saves onboarding's answers; `complete` finishes it (the server checks everything's connected). */
export const useSaveOnboarding = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { heardFrom?: string; complete?: true }) => api.patch<MeUser>('/auth/me/onboarding', input),
    onSuccess: (me) => queryClient.setQueriesData({ queryKey: GET_ME_QUERY_KEY }, me),
  })
}
