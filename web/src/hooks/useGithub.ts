import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'

export interface GithubInstallation {
  id: number
  account: string
  avatarUrl: string | null
  type: string
  repositorySelection: 'all' | 'selected'
  settingsUrl: string
  /** Whether new repos can be made there: now, once its owner approves the permission on GitHub, or not at all. */
  repoCreation?: 'ready' | 'needs_approval' | 'unavailable'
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
export const GITHUB_KEYS = [STATUS_KEY, REPOS_KEY]

export const useGithubStatus = () =>
  useQuery({
    queryKey: STATUS_KEY,
    queryFn: async () => (await api.get('/github')).data.data as GithubStatus,
    // Connect/install URLs carry a 10-minute signed state.
    staleTime: 5 * 60_000,
  })

/** Reloads GitHub's status and repos now, after a trip to GitHub. Resolves to the new status. */
export const useRefreshGithub = () => {
  const queryClient = useQueryClient()
  return async () => {
    void queryClient.invalidateQueries({ queryKey: REPOS_KEY })
    return queryClient.fetchQuery({
      queryKey: STATUS_KEY,
      queryFn: async () => (await api.get('/github')).data.data as GithubStatus,
      staleTime: 0,
    })
  }
}

export const useGithubRepos = (enabled: boolean) =>
  useQuery({
    queryKey: REPOS_KEY,
    queryFn: async () => (await api.get('/github/repos')).data.data as GithubRepo[],
    enabled,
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

/** Where a new repo can go: accounts ready for one first, then those that have to approve it. None: it isn't offered. */
export const repoOwners = (status: GithubStatus | undefined) => {
  const all = status?.configured && status.connected && !status.needsReconnect ? status.installations : []
  return [...all.filter((i) => i.repoCreation === 'ready'), ...all.filter((i) => i.repoCreation === 'needs_approval')]
}

/** What GitHub takes as a repo's name. */
export const REPO_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/

/** Makes a repo on GitHub. It's in the list at once, with its one branch. */
export const useCreateRepo = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: { owner: string; name: string; private: boolean }) =>
      (await api.post('/github/repos', input)).data.data as GithubRepo,
    onSuccess: (repo) => {
      queryClient.setQueryData<GithubRepo[]>(REPOS_KEY, (repos) => repos && [repo, ...repos.filter((r) => r.fullName !== repo.fullName)])
      queryClient.setQueryData(['github-branches', repo.fullName], { defaultBranch: repo.defaultBranch, branches: [repo.defaultBranch] })
    },
  })
}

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
