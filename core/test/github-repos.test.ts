import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encrypt } from '../src/lib/crypto.js'
import { GitHubError } from '../src/lib/github.js'
import { HttpError } from '../src/lib/http-error.js'

const { findUniqueMock, githubRequestWithHeadersMock } = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  githubRequestWithHeadersMock: vi.fn(),
}))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    gitHubConnection: {
      findUnique: findUniqueMock,
    },
  },
}))

vi.mock('../src/lib/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/github.js')>()
  return {
    ...actual,
    githubConfigured: true,
    authorizeUrl: () => 'https://github.com/login/oauth/authorize',
    installUrl: () => 'https://github.com/apps/lunal/installations/new',
    githubRequestWithHeaders: githubRequestWithHeadersMock,
    githubRequest: async (path: string, token: string, options?: { method?: string; body?: unknown }) =>
      (await githubRequestWithHeadersMock(path, token, options)).data,
  }
})

import { clearRepoCache, getGitHubStatus, listRepos } from '../src/services/github-service.js'

const makeRepo = (index: number, overrides: Partial<{ full_name: string; pushed_at: string | null }> = {}) => ({
  name: `repo-${index}`,
  full_name: overrides.full_name ?? `user/repo-${index}`,
  private: false,
  default_branch: 'main',
  pushed_at: overrides.pushed_at ?? `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}Z`,
  owner: { login: 'user' },
  permissions: { pull: true, push: true },
})

const makeInstallation = (id: number, login = `org-${id}`) => ({
  id,
  html_url: '',
  repository_selection: 'all' as const,
  account: { login, avatar_url: '', type: 'Organization' },
})

describe('listRepos pagination & resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearRepoCache()
    const userId = 'user-1'
    const secret = encrypt(JSON.stringify({ accessToken: 'ghu_test', expiresAt: Date.now() + 3_600_000 }), `github-connection:${userId}`)
    findUniqueMock.mockResolvedValue({
      id: 'conn-1',
      userId,
      githubUserId: 1,
      login: 'user',
      avatarUrl: null,
      secret,
    })
  })

  it('paginates installation repositories beyond the first 100 in parallel and sorts newest first', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeRepo(i + 1))
    const page2 = [
      ...Array.from({ length: 7 }, (_, i) => makeRepo(101 + i)),
      makeRepo(108, { full_name: 'user/newest-repo', pushed_at: '2026-12-25T15:00:00Z' }),
    ]

    githubRequestWithHeadersMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return { data: { installations: [makeInstallation(42, 'user')], total_count: 1 }, link: null }
      }
      if (path === '/user/installations/42/repositories?per_page=100&page=1') {
        return { data: { repositories: page1, total_count: 108 }, link: null }
      }
      if (path === '/user/installations/42/repositories?per_page=100&page=2') {
        return { data: { repositories: page2, total_count: 108 }, link: null }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos).toHaveLength(108)
    expect(repos[0]!.fullName).toBe('user/newest-repo')
    expect(githubRequestWithHeadersMock).toHaveBeenCalledWith('/user/installations/42/repositories?per_page=100&page=2', 'ghu_test')
  })

  it('follows Link rel="next" when total_count is absent and enforces the 5000-repo cap', async () => {
    githubRequestWithHeadersMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return { data: { installations: [makeInstallation(42, 'user')] }, link: null }
      }
      const match = /^\/user\/installations\/42\/repositories\?per_page=100&page=(\d+)$/.exec(path)
      if (match) {
        const page = Number(match[1])
        const batch = Array.from({ length: 100 }, (_, i) => makeRepo((page - 1) * 100 + i + 1))
        return {
          data: { repositories: batch },
          link: page < 55 ? `<https://api.github.com/user/installations/42/repositories?page=${page + 1}>; rel="next"` : null,
        }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos).toHaveLength(5_000)
    expect(githubRequestWithHeadersMock).not.toHaveBeenCalledWith('/user/installations/42/repositories?per_page=100&page=51', 'ghu_test')
  })

  it('paginates through /user/installations beyond 100 installations', async () => {
    const instPage1 = Array.from({ length: 100 }, (_, i) => makeInstallation(i + 1))
    const instPage2 = [makeInstallation(101)]

    githubRequestWithHeadersMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return { data: { installations: instPage1, total_count: 101 }, link: null }
      }
      if (path === '/user/installations?per_page=100&page=2') {
        return { data: { installations: instPage2, total_count: 101 }, link: null }
      }
      const match = /^\/user\/installations\/(\d+)\/repositories\?per_page=100&page=1$/.exec(path)
      if (match) {
        const id = Number(match[1])
        return {
          data: { repositories: id === 101 ? [makeRepo(101, { full_name: 'org-101/app' })] : [], total_count: id === 101 ? 1 : 0 },
          link: null,
        }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos.map((r) => r.fullName)).toEqual(['org-101/app'])
    const status = await getGitHubStatus('user-1')
    expect(status.configured && status.connected && !status.needsReconnect ? status.installations : []).toHaveLength(101)
  })

  it('keeps working installations when another fails with 403/500, but still rethrows 401 reconnect', async () => {
    githubRequestWithHeadersMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return {
          data: { installations: [makeInstallation(1, 'ok-org'), makeInstallation(2, 'sso-org')], total_count: 2 },
          link: null,
        }
      }
      if (path === '/user/installations/1/repositories?per_page=100&page=1') {
        return { data: { repositories: [makeRepo(1, { full_name: 'ok-org/repo' })], total_count: 1 }, link: null }
      }
      if (path === '/user/installations/2/repositories?per_page=100&page=1') {
        throw new GitHubError(403, 'Resource protected by organization SAML enforcement')
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos.map((r) => r.fullName)).toEqual(['ok-org/repo'])

    clearRepoCache()
    githubRequestWithHeadersMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return { data: { installations: [makeInstallation(1), makeInstallation(2)], total_count: 2 }, link: null }
      }
      if (path === '/user/installations/1/repositories?per_page=100&page=1') {
        return { data: { repositories: [makeRepo(1)], total_count: 1 }, link: null }
      }
      if (path === '/user/installations/2/repositories?per_page=100&page=1') {
        throw new GitHubError(401, 'Bad credentials')
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    await expect(listRepos('user-1')).rejects.toMatchObject<Partial<HttpError>>({ code: 'github_reconnect_required' })
  })

  it('serves cached repositories within the short server TTL', async () => {
    githubRequestWithHeadersMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return { data: { installations: [makeInstallation(1)], total_count: 1 }, link: null }
      }
      if (path === '/user/installations/1/repositories?per_page=100&page=1') {
        return { data: { repositories: [makeRepo(1)], total_count: 1 }, link: null }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const first = await listRepos('user-1')
    const second = await listRepos('user-1')
    expect(first).toEqual(second)
    expect(githubRequestWithHeadersMock).toHaveBeenCalledTimes(2)
  })
})
