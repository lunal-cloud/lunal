import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'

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
    queryFn: async () => (await api.get('/github')).data.data as GithubStatus,
    // Connect/install URLs carry a 10-minute signed state.
    staleTime: 5 * 60_000,
  })

export interface GithubReposMeta {
  partial: boolean
  truncated: boolean
}

const REPOS_META_KEY = ['github-repos-meta'] as const

/** Reloads GitHub's status and repos now, after a trip to GitHub. Resolves to the new status. */
export const useRefreshGithub = () => {
  const queryClient = useQueryClient()
  return async () => {
    const status = await queryClient.fetchQuery({
      queryKey: STATUS_KEY,
      queryFn: async () => (await api.get('/github?refresh=1')).data.data as GithubStatus,
      staleTime: 0,
    })
    void queryClient.invalidateQueries({ queryKey: REPOS_KEY })
    return status
  }
}

export const useGithubRepos = (enabled: boolean) => {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: REPOS_KEY,
    queryFn: async () => {
      const res = (await api.get('/github/repos')).data as { data: GithubRepo[]; meta?: GithubReposMeta }
      if (res.meta) queryClient.setQueryData(REPOS_META_KEY, res.meta)
      return res.data
    },
    enabled,
    staleTime: 60_000,
  })
}

export const useGithubReposMeta = () =>
  useQuery({
    queryKey: REPOS_META_KEY,
    queryFn: () => ({ partial: false, truncated: false }) satisfies GithubReposMeta,
    enabled: false,
    initialData: { partial: false, truncated: false } satisfies GithubReposMeta,
  })

/** A repo's branches, its default first. */
export const useRepoBranches = (repo: string | null) =>
  useQuery({
    queryKey: ['github-branches', repo],
    queryFn: async () =>
      (await api.get('/github/branches', { params: { repo } })).data.data as { defaultBranch: string; branches: string[] },
    enabled: !!repo,
    staleTime: 60_000,
  })

export const useCompleteGithubConnection = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: { code: string; state: string }) => (await api.post('/github/callback', input)).data.data as GithubStatus,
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
