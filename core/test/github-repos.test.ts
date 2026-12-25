import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encrypt } from '../src/lib/crypto.js'

const { findUniqueMock, githubRequestMock } = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  githubRequestMock: vi.fn(),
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
    githubRequest: githubRequestMock,
  }
})

import { listRepos } from '../src/services/github-service.js'

const makeRepo = (index: number, overrides: Partial<{ full_name: string; pushed_at: string | null }> = {}) => ({
  name: `repo-${index}`,
  full_name: overrides.full_name ?? `user/repo-${index}`,
  private: false,
  default_branch: 'main',
  pushed_at: overrides.pushed_at ?? `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}Z`,
  owner: { login: 'user' },
  permissions: { pull: true, push: true },
})

describe('listRepos pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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

  it('paginates installation repositories beyond the first 100 and sorts newest first', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeRepo(i + 1))
    const page2 = [
      ...Array.from({ length: 7 }, (_, i) => makeRepo(101 + i)),
      makeRepo(108, { full_name: 'user/newest-repo', pushed_at: '2026-12-25T15:00:00Z' }),
    ]

    githubRequestMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return {
          installations: [{ id: 42, html_url: '', repository_selection: 'all', account: { login: 'user', avatar_url: '', type: 'User' } }],
          total_count: 1,
        }
      }
      if (path === '/user/installations/42/repositories?per_page=100&page=1') {
        return { repositories: page1, total_count: 108 }
      }
      if (path === '/user/installations/42/repositories?per_page=100&page=2') {
        return { repositories: page2, total_count: 108 }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos).toHaveLength(108)
    expect(repos[0]!.fullName).toBe('user/newest-repo')
    expect(githubRequestMock).toHaveBeenCalledWith('/user/installations/42/repositories?per_page=100&page=2', 'ghu_test')
  })

  it('stops when total_count matches the first page of 100 repos', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeRepo(i + 1))

    githubRequestMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return {
          installations: [{ id: 42, html_url: '', repository_selection: 'all', account: { login: 'user', avatar_url: '', type: 'User' } }],
          total_count: 1,
        }
      }
      if (path === '/user/installations/42/repositories?per_page=100&page=1') {
        return { repositories: page1, total_count: 100 }
      }
      throw new Error(`Unexpected extra request: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos).toHaveLength(100)
    expect(githubRequestMock).toHaveBeenCalledTimes(2)
  })

  it('deduplicates repositories returned across multiple installations', async () => {
    const sharedRepo = makeRepo(1, { full_name: 'org/shared-repo', pushed_at: '2026-12-25T10:00:00Z' })

    githubRequestMock.mockImplementation(async (path: string) => {
      if (path === '/user/installations?per_page=100&page=1') {
        return {
          installations: [
            { id: 1, html_url: '', repository_selection: 'all', account: { login: 'user', avatar_url: '', type: 'User' } },
            { id: 2, html_url: '', repository_selection: 'all', account: { login: 'org', avatar_url: '', type: 'Organization' } },
          ],
          total_count: 2,
        }
      }
      if (path === '/user/installations/1/repositories?per_page=100&page=1') {
        return { repositories: [sharedRepo], total_count: 1 }
      }
      if (path === '/user/installations/2/repositories?per_page=100&page=1') {
        return { repositories: [sharedRepo, makeRepo(2, { full_name: 'org/other' })], total_count: 2 }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const repos = await listRepos('user-1')
    expect(repos.map((r) => r.fullName)).toEqual(['org/shared-repo', 'org/other'])
  })
})
