import type { GitHubConnection } from '../generated/prisma/client.js'
import { decrypt, encrypt, signState, verifyState } from '../lib/crypto.js'
import {
  authorizeUrl,
  createRepoToken,
  exchangeOAuthCode,
  getRepoInstallationId,
  githubConfigured,
  GitHubError,
  githubRequest,
  githubRequestWithHeaders,
  hasNextLink,
  installUrl,
  refreshUserToken,
  revokeUserGrant,
  type UserTokenSet,
} from '../lib/github.js'
import { errorReason } from '../lib/error-reason.js'
import { badRequest, conflict, HttpError, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'

const secretContext = (userId: string) => `github-connection:${userId}`
const REFRESH_MARGIN_MS = 60_000

const isUniqueViolation = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002'

const reconnectRequired = () => new HttpError(409, 'github_reconnect_required', 'GitHub access expired. Reconnect GitHub.')

/** Maps GitHub API failures to client-safe errors. */
const toHttpError = (error: unknown): never => {
  if (!(error instanceof GitHubError)) throw error
  if (error.status === 401) throw reconnectRequired()
  if (error.status === 404) throw notFoundError('Repository not found, or the GitHub App can’t access it.')
  if (error.status === 403 || error.status === 429) {
    throw new HttpError(429, 'github_rate_limited', 'GitHub is rate limiting requests. Try again shortly.')
  }
  if (error.status === 422) throw badRequest('github_invalid_request', error.message.slice(0, 300))
  console.error('[github]', error)
  throw new HttpError(502, 'github_error', `GitHub returned an error (${error.status}): ${errorReason(error)}`)
}

const github = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch (error) {
    return toHttpError(error)
  }
}

const readTokens = (connection: GitHubConnection): UserTokenSet => JSON.parse(decrypt(connection.secret, secretContext(connection.userId)))

const getConnection = (userId: string) => prisma.gitHubConnection.findUnique({ where: { userId } })

/**
 * The user's GitHub token, refreshed when close to expiry. GitHub refresh
 * tokens are single-use, so a concurrent request may have refreshed first;
 * on failure we re-read and use whatever that request stored.
 */
const userToken = async (userId: string): Promise<string> => {
  const connection = await getConnection(userId)
  if (!connection) throw conflict('github_not_connected', 'Connect GitHub first.')

  const tokens = readTokens(connection)
  if (!tokens.expiresAt || tokens.expiresAt - REFRESH_MARGIN_MS > Date.now()) return tokens.accessToken
  if (!tokens.refreshToken) throw reconnectRequired()

  try {
    const refreshed = await refreshUserToken(tokens.refreshToken)
    await prisma.gitHubConnection.updateMany({
      where: { id: connection.id, secret: connection.secret },
      data: { secret: encrypt(JSON.stringify(refreshed), secretContext(userId)) },
    })
    return refreshed.accessToken
  } catch (error) {
    const latest = await getConnection(userId)
    if (latest && latest.secret !== connection.secret) return readTokens(latest).accessToken
    if (error instanceof GitHubError) throw reconnectRequired()
    throw error
  }
}

interface GitHubInstallation {
  id: number
  html_url: string
  repository_selection: 'all' | 'selected'
  account: { login: string; avatar_url: string; type: string } | null
}

const MAX_INSTALLATIONS = 500
const MAX_REPOS_PER_INSTALLATION = 5_000
const PAGE_SIZE = 100
const GITHUB_CONCURRENCY = 5
const MAX_REPO_REQUESTS_PER_CALL = 200
const REPO_CACHE_TTL_MS = 60_000
const REPO_CACHE_MAX_USERS = 500

export interface RepoListItem {
  fullName: string
  private: boolean
  defaultBranch: string
  pushedAt: string | null
  canPush: boolean
}

export interface RepoListResult {
  repos: RepoListItem[]
  partial: boolean
  truncated: boolean
}

const repoCache = new Map<string, { repos: RepoListItem[]; expiresAt: number }>()
let globalCacheGeneration = 0
const userCacheGeneration = new Map<string, number>()

const getCacheGeneration = (userId: string) => globalCacheGeneration + (userCacheGeneration.get(userId) ?? 0)

/** Clears the short-lived per-user repo cache (used on connect/disconnect/refresh and tests). */
export const clearRepoCache = (userId?: string) => {
  if (userId) {
    repoCache.delete(userId)
    userCacheGeneration.set(userId, (userCacheGeneration.get(userId) ?? 0) + 1)
  } else {
    repoCache.clear()
    globalCacheGeneration += 1
  }
}

class RequestBudgetError extends Error {
  constructor() {
    super('GitHub repository request budget exceeded')
    this.name = 'RequestBudgetError'
  }
}

const isReconnectError = (error: unknown): error is HttpError => error instanceof HttpError && error.code === 'github_reconnect_required'

type Limiter = <T>(fn: () => Promise<T>) => Promise<T>

const createLimiter = (concurrency: number): Limiter => {
  let active = 0
  const queue: Array<() => void> = []
  const acquire = () =>
    active < concurrency
      ? ((active += 1), Promise.resolve())
      : new Promise<void>((resolve) =>
          queue.push(() => {
            active += 1
            resolve()
          }),
        )
  const release = () => {
    active -= 1
    const next = queue.shift()
    if (next) next()
  }
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    await acquire()
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

const mapWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
  run: Limiter = (task) => task(),
): Promise<{ results: Array<R | undefined>; error?: unknown }> => {
  const results = Array.from<R | undefined>({ length: items.length })
  let next = 0
  let failed = false
  let firstError: unknown
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed && next < items.length) {
      const idx = next++
      try {
        results[idx] = await run(() => fn(items[idx]!))
      } catch (error) {
        if (!failed) {
          failed = true
          firstError = error
        }
        return
      }
    }
  })
  await Promise.all(workers)
  return firstError === undefined ? { results } : { results, error: firstError }
}

const paginate = async <T>(
  limit: number,
  fetchPage: (page: number) => Promise<{ items: T[]; totalCount?: number; hasNext: boolean }>,
  options: { run?: Limiter; onPageError?: (page: number, error: unknown) => void } = {},
): Promise<{ items: T[]; partial: boolean; truncated: boolean }> => {
  const maxPages = Math.ceil(limit / PAGE_SIZE)
  const run = options.run ?? ((task) => task())
  const first = await run(() => fetchPage(1))
  const all = [...first.items]
  let partial = false
  let truncated = false

  if (first.totalCount !== undefined) {
    if (first.totalCount > limit) truncated = true
    const targetPages = Math.min(maxPages, Math.ceil(Math.min(first.totalCount, limit) / PAGE_SIZE))
    if (targetPages > 1) {
      const pageNumbers = Array.from({ length: targetPages - 1 }, (_, i) => i + 2)
      const { results, error } = await mapWithConcurrency(pageNumbers, GITHUB_CONCURRENCY, (page) => fetchPage(page), run)
      for (const batch of results) {
        if (batch) all.push(...batch.items)
      }
      if (error !== undefined) {
        if (isReconnectError(error)) throw error
        partial = true
        options.onPageError?.(2, error)
      }
    }
  } else {
    let hasNext = first.hasNext
    for (let page = 2; page <= maxPages && hasNext && all.length < limit; page++) {
      try {
        const batch = await run(() => fetchPage(page))
        all.push(...batch.items)
        hasNext = batch.hasNext
      } catch (error) {
        if (isReconnectError(error)) throw error
        partial = true
        options.onPageError?.(page, error)
        hasNext = false
        break
      }
    }
    if (hasNext && all.length >= limit) truncated = true
  }

  return { items: all.slice(0, limit), partial, truncated }
}

const listInstallations = (token: string, run?: Limiter) =>
  paginate(
    MAX_INSTALLATIONS,
    async (page) => {
      const { data, link } = await github(() =>
        githubRequestWithHeaders<{ installations: GitHubInstallation[]; total_count?: number }>(
          `/user/installations?per_page=${PAGE_SIZE}&page=${page}`,
          token,
        ),
      )
      return {
        items: data.installations,
        totalCount: data.total_count,
        hasNext: hasNextLink(link) || data.installations.length >= PAGE_SIZE,
      }
    },
    {
      run,
      onPageError: (page, error) => console.warn(`GitHub installations page ${page} failed:`, error),
    },
  )

const listInstallationRepos = (installationId: number, token: string, run: Limiter) =>
  paginate(
    MAX_REPOS_PER_INSTALLATION,
    async (page) => {
      const { data, link } = await github(() =>
        githubRequestWithHeaders<{ repositories: GitHubRepo[]; total_count?: number }>(
          `/user/installations/${installationId}/repositories?per_page=${PAGE_SIZE}&page=${page}`,
          token,
        ),
      )
      return {
        items: data.repositories,
        totalCount: data.total_count,
        hasNext: hasNextLink(link) || data.repositories.length >= PAGE_SIZE,
      }
    },
    {
      run,
      onPageError: (page, error) => console.warn(`GitHub repos page ${page} failed for installation ${installationId}:`, error),
    },
  )

export const getGitHubStatus = async (userId: string) => {
  if (!githubConfigured) return { configured: false as const }

  const connection = await getConnection(userId)
  const urls = { connectUrl: authorizeUrl(signState(userId)), installUrl: installUrl(signState(userId)) }
  if (!connection) return { configured: true as const, connected: false as const, ...urls }

  try {
    const token = await userToken(userId)
    const { items: installations } = await listInstallations(token)
    return {
      configured: true as const,
      connected: true as const,
      account: { login: connection.login, avatarUrl: connection.avatarUrl },
      installations: installations.map((installation) => ({
        id: installation.id,
        account: installation.account?.login ?? 'unknown',
        avatarUrl: installation.account?.avatar_url ?? null,
        type: installation.account?.type ?? 'User',
        repositorySelection: installation.repository_selection,
        settingsUrl: installation.html_url,
      })),
      ...urls,
    }
  } catch (error) {
    if (error instanceof HttpError && error.code === 'github_reconnect_required') {
      return {
        configured: true as const,
        connected: true as const,
        needsReconnect: true,
        account: { login: connection.login, avatarUrl: connection.avatarUrl },
        installations: [],
        ...urls,
      }
    }
    throw error
  }
}

/** Completes the OAuth (or install + OAuth) redirect and links the GitHub account. */
export const completeGitHubConnection = async (userId: string, code: string, state: string) => {
  if (!verifyState(state, userId)) throw badRequest('invalid_state', 'This GitHub link expired. Try connecting again.')

  const tokens = await github(() => exchangeOAuthCode(code))
  const profile = await github(() => githubRequest<{ id: number; login: string; avatar_url: string }>('/user', tokens.accessToken))

  const data = {
    githubUserId: profile.id,
    login: profile.login,
    avatarUrl: profile.avatar_url || null,
    secret: encrypt(JSON.stringify(tokens), secretContext(userId)),
  }
  try {
    await prisma.gitHubConnection.upsert({ where: { userId }, create: { userId, ...data }, update: data })
    clearRepoCache(userId)
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('github_account_in_use', `@${profile.login} is already connected to another account.`)
    }
    throw error
  }
}

export const disconnectGitHub = async (userId: string) => {
  const connection = await getConnection(userId)
  if (!connection) return
  await revokeUserGrant(readTokens(connection).accessToken)
  await prisma.gitHubConnection.delete({ where: { id: connection.id } })
  clearRepoCache(userId)
}

interface GitHubRepo {
  name: string
  full_name: string
  private: boolean
  default_branch: string
  pushed_at: string | null
  owner: { login: string }
  permissions?: { pull: boolean; push: boolean }
}

/** Repos both the user and the app can reach, most recently pushed first. */
export const listRepos = async (userId: string, options: { refresh?: boolean } = {}): Promise<RepoListResult> => {
  if (options.refresh) clearRepoCache(userId)

  const token = await userToken(userId)
  const generation = getCacheGeneration(userId)
  const now = Date.now()
  const cached = repoCache.get(userId)
  if (cached && cached.expiresAt > now) {
    return { repos: cached.repos, partial: false, truncated: false }
  }

  const concurrencyLimiter = createLimiter(GITHUB_CONCURRENCY)
  let requestsUsed = 0
  const budgetedRun: Limiter = (task) =>
    concurrencyLimiter(async () => {
      if (requestsUsed >= MAX_REPO_REQUESTS_PER_CALL) {
        throw new RequestBudgetError()
      }
      requestsUsed += 1
      return task()
    })

  const installationsResult = await listInstallations(token, budgetedRun)
  const installations = installationsResult.items
  let partial = installationsResult.partial
  let truncated = installationsResult.truncated

  const { results: settled } = await mapWithConcurrency(installations, GITHUB_CONCURRENCY, async (installation) => {
    try {
      return { status: 'fulfilled' as const, value: await listInstallationRepos(installation.id, token, budgetedRun) }
    } catch (reason) {
      return { status: 'rejected' as const, reason }
    }
  })

  const collected: GitHubRepo[] = []
  let firstError: unknown = null
  for (const entry of settled) {
    if (!entry) continue
    if (entry.status === 'fulfilled') {
      collected.push(...entry.value.items)
      if (entry.value.partial) partial = true
      if (entry.value.truncated) truncated = true
      continue
    }
    if (isReconnectError(entry.reason)) {
      throw entry.reason
    }
    partial = true
    console.warn('GitHub installation repo listing failed:', entry.reason)
    firstError ??= entry.reason
  }

  if (installations.length > 0 && collected.length === 0 && firstError) {
    throw firstError
  }

  // Defensive dedup in case overlapping installations ever return the same repo.
  const seen = new Set<string>()
  const repos = collected
    .filter((repo) => {
      if (seen.has(repo.full_name)) return false
      seen.add(repo.full_name)
      return true
    })
    .sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''))
    .map((repo) => ({
      fullName: repo.full_name,
      private: repo.private,
      defaultBranch: repo.default_branch,
      pushedAt: repo.pushed_at,
      canPush: repo.permissions?.push ?? false,
    }))

  if (!partial && !truncated && getCacheGeneration(userId) === generation) {
    if (repoCache.size >= REPO_CACHE_MAX_USERS) {
      const oldestKey = repoCache.keys().next().value
      if (oldestKey !== undefined) repoCache.delete(oldestKey)
    }
    repoCache.set(userId, { repos, expiresAt: now + REPO_CACHE_TTL_MS })
  }
  return { repos, partial, truncated }
}

export const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/

/** Branch names we accept from users: safe for shells and valid as git refs. */
export const BRANCH_PATTERN = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,200}(?<![./])$/

/** A repo to work in: owner/name and the branch to start from (null = its default). */
export interface RepoRef {
  fullName: string
  baseBranch: string | null
}

export interface RepoAccess {
  owner: string
  name: string
  fullName: string
  defaultBranch: string
  canPush: boolean
  /** Short-lived installation token scoped to just this repo. */
  token: string
  /** Commit identity: the user's GitHub noreply address. */
  author: { name: string; email: string }
}

/**
 * Checks the *user* can access the repo (their token only sees repos both
 * they and the app can reach), then mints a repo-scoped installation token.
 * Org members never get more than their own GitHub permissions.
 */
export const getRepoAccess = async (userId: string, fullName: string, need: 'pull' | 'push'): Promise<RepoAccess> => {
  if (!REPO_PATTERN.test(fullName)) throw badRequest('invalid_repo', 'Use the owner/name form.')
  const token = await userToken(userId)
  const repo = await github(() => githubRequest<GitHubRepo>(`/repos/${fullName}`, token))

  const canPush = repo.permissions?.push ?? false
  if (need === 'push' && !canPush) {
    throw new HttpError(403, 'github_no_push_access', `You don't have push access to ${repo.full_name}.`)
  }

  const installationId = await github(() => getRepoInstallationId(repo.owner.login, repo.name))
  const repoToken = await github(() => createRepoToken(installationId, repo.name, canPush ? 'write' : 'read'))

  const connection = (await getConnection(userId))!
  return {
    owner: repo.owner.login,
    name: repo.name,
    fullName: repo.full_name,
    defaultBranch: repo.default_branch,
    canPush,
    token: repoToken,
    author: {
      name: connection.login,
      email: `${connection.githubUserId}+${connection.login}@users.noreply.github.com`,
    },
  }
}

/** Branches GitHub lists past this many are left out (the default one is always in). */
const MAX_BRANCHES = 300

/** A repo's branch names, its default first, for picking which branch tasks start from. */
export const listBranches = async (userId: string, fullName: string) => {
  if (!REPO_PATTERN.test(fullName)) throw badRequest('invalid_repo', 'Use the owner/name form.')
  // Only repos the user and the app can both reach.
  const access = await getRepoAccess(userId, fullName, 'pull')
  const token = await userToken(userId)
  const names: string[] = []
  for (let page = 1; names.length < MAX_BRANCHES; page++) {
    const batch = await github(() =>
      githubRequest<{ name: string }[]>(`/repos/${access.fullName}/branches?per_page=100&page=${page}`, token),
    )
    names.push(...batch.map((branch) => branch.name))
    if (batch.length < 100) break
  }
  return {
    defaultBranch: access.defaultBranch,
    branches: [access.defaultBranch, ...names.filter((name) => name !== access.defaultBranch).sort((a, b) => a.localeCompare(b))],
  }
}
