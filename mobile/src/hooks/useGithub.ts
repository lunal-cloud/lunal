import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'

export interface GithubInstallation {
  id: number
  account: string
  avatarUrl: string | null
  type: string
  repositorySelection: 'all' | 'selected'
  settingsUrl: string
}

export type GithubStatus =
  | { configured: false }
  | { configured: true; connected: false; connectUrl: string; installUrl: string }
  | {
      configured: true
      connected: true
      needsReconnect?: boolean
      account: { login: string; avatarUrl: string | null }
      installations: GithubInstallation[]
      connectUrl: string
      installUrl: string
    }

export interface GithubRepo {
  fullName: string
  private: boolean
  defaultBranch: string
  pushedAt: string | null
  canPush: boolean
}

const STATUS_KEY = ['github-status'] as const
const REPOS_KEY = ['github-repos'] as const

export const useGithubStatus = () =>
  useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => api.get<GithubStatus>('/github'),
    // Connect/install URLs carry a 10-minute signed state.
    staleTime: 5 * 60_000,
  })

/** Reloads GitHub's status and repos now, after a trip to GitHub. Resolves to the new status. */
export const useRefreshGithub = () => {
  const queryClient = useQueryClient()
  return async () => {
    const status = await queryClient.fetchQuery({
      queryKey: STATUS_KEY,
      queryFn: () => api.get<GithubStatus>('/github?refresh=1'),
      staleTime: 0,
    })
    void queryClient.invalidateQueries({ queryKey: REPOS_KEY })
    return status
  }
}

export const useGithubRepos = (enabled: boolean) =>
  useQuery({
    queryKey: REPOS_KEY,
    queryFn: () => api.get<GithubRepo[]>('/github/repos'),
    enabled,
    staleTime: 60_000,
  })

/** A repo's branches, its default first. */
export const useRepoBranches = (repo: string | null) =>
  useQuery({
    queryKey: ['github-branches', repo],
    queryFn: () => api.get<{ defaultBranch: string; branches: string[] }>('/github/branches', { params: { repo } }),
    enabled: !!repo,
    staleTime: 60_000,
  })

export const useCompleteGithubConnection = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { code: string; state: string }) => api.post<GithubStatus>('/github/callback', input),
    onSuccess: (status) => {
      queryClient.setQueryData(STATUS_KEY, status)
      void queryClient.invalidateQueries({ queryKey: REPOS_KEY })
    },
  })
}

export const useDisconnectGithub = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.delete('/github')
    },
    // Shows as disconnected at once; put back if the server refuses.
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: STATUS_KEY })
      const previous = queryClient.getQueryData<GithubStatus>(STATUS_KEY)
      if (previous?.configured) {
        const disconnected: GithubStatus = {
          configured: true,
          connected: false,
          connectUrl: previous.connectUrl,
          installUrl: previous.installUrl,
        }
        queryClient.setQueryData<GithubStatus>(STATUS_KEY, disconnected)
      }
      return previous
    },
    onError: (_error, _input, previous) => queryClient.setQueryData(STATUS_KEY, previous),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY })
      queryClient.removeQueries({ queryKey: REPOS_KEY })
    },
  })
}
