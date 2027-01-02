import type { GitHubConnection } from '../generated/prisma/client.js'
import { decrypt, encrypt, signState, verifyState } from '../lib/crypto.js'
import {
  allowsRepoCreation,
  appAsksForRepoCreation,
  authorizeUrl,
  createRepoToken,
  exchangeOAuthCode,
  getRepoInstallationId,
  githubConfigured,
  GitHubError,
  githubRequest,
  installUrl,
  refreshUserToken,
  revokeUserGrant,
  type GitHubPermissions,
  type UserTokenSet,
} from '../lib/github.js'
import { errorReason } from '../lib/error-reason.js'
import { badRequest, conflict, forbidden, HttpError, notFoundError } from '../lib/http-error.js'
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
export const userToken = async (userId: string): Promise<string> => {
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
  permissions?: GitHubPermissions
  account: { id: number; login: string; avatar_url: string; type: string } | null
}

/**
 * Whether new repos can be made where the app is installed: "ready", or once the
 * permission for it is approved on GitHub. Never on someone else's own account,
 * which is listed too for people they share a repo with.
 */
export type RepoCreation = 'ready' | 'needs_approval' | 'unavailable'

const repoCreation = (installation: GitHubInstallation, githubUserId: number, asked: boolean): RepoCreation => {
  const { account } = installation
  if (!account || (account.type !== 'Organization' && account.id !== githubUserId)) return 'unavailable'
  if (allowsRepoCreation(installation.permissions)) return 'ready'
  return asked ? 'needs_approval' : 'unavailable'
}

export const getGitHubStatus = async (userId: string) => {
  if (!githubConfigured) return { configured: false as const }

  const connection = await getConnection(userId)
  const urls = { connectUrl: authorizeUrl(signState(userId)), installUrl: installUrl(signState(userId)) }
  if (!connection) return { configured: true as const, connected: false as const, ...urls }

  try {
    const token = await userToken(userId)
    const { installations } = await github(() =>
      githubRequest<{ installations: GitHubInstallation[] }>('/user/installations?per_page=100', token),
    )
    // Only a part of the page: without an answer, new repos just aren't offered.
    const asked = installations.length > 0 && (await appAsksForRepoCreation().catch(() => false))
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
        repoCreation: repoCreation(installation, connection.githubUserId, asked),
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
  // GitHub only takes a token that still works, and one lasts 8 hours: renewed if it's past that.
  const token = await userToken(userId).catch(() => readTokens(connection).accessToken)
  await revokeUserGrant(token)
  await prisma.gitHubConnection.delete({ where: { id: connection.id } })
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

const toRepoDto = (repo: GitHubRepo) => ({
  fullName: repo.full_name,
  private: repo.private,
  defaultBranch: repo.default_branch,
  pushedAt: repo.pushed_at,
  canPush: repo.permissions?.push ?? false,
})

/** Repos both the user and the app can reach, most recently pushed first. */
export const listRepos = async (userId: string) => {
  const token = await userToken(userId)
  const { installations } = await github(() =>
    githubRequest<{ installations: GitHubInstallation[] }>('/user/installations?per_page=100', token),
  )

  const pages = await Promise.all(
    installations.map((installation) =>
      github(() =>
        githubRequest<{ repositories: GitHubRepo[] }>(`/user/installations/${installation.id}/repositories?per_page=100`, token),
      ),
    ),
  )

  return pages
    .flatMap((page) => page.repositories)
    .sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''))
    .map(toRepoDto)
}

/**
 * Makes a repo on GitHub as the user, in their account or an organization the
 * app is installed on. The app reaches the repos it makes, also where it was
 * given only some. It starts with a README: a repo with no commit has no branch
 * for a task to start from.
 */
export const createRepo = async (userId: string, input: { owner: string; name: string; private: boolean }) => {
  const token = await userToken(userId)
  const connection = (await getConnection(userId))!
  const { installations } = await github(() =>
    githubRequest<{ installations: GitHubInstallation[] }>('/user/installations?per_page=100', token),
  )
  const installation = installations.find((i) => i.account?.login.toLowerCase() === input.owner.toLowerCase())
  if (!installation?.account) throw notFoundError(`The GitHub App isn't installed on ${input.owner}.`)
  const owner = installation.account.login
  // Asked or not makes no difference here: it isn't allowed yet either way.
  if (repoCreation(installation, connection.githubUserId, true) !== 'ready') {
    throw forbidden('github_repo_creation_not_allowed', `The GitHub App isn't allowed to create repositories in ${owner} yet.`)
  }

  try {
    const repo = await githubRequest<GitHubRepo>(
      installation.account.type === 'Organization' ? `/orgs/${encodeURIComponent(owner)}/repos` : '/user/repos',
      token,
      { method: 'POST', body: { name: input.name, private: input.private, auto_init: true } },
    )
    return { ...toRepoDto(repo), canPush: true }
  } catch (error) {
    if (error instanceof GitHubError) {
      if (error.status === 422) {
        if (error.details.some((detail) => /already exists/i.test(detail))) {
          throw conflict('github_repo_exists', `${owner}/${input.name} already exists.`)
        }
        // An organization's own rules (no public repos, say), in GitHub's words.
        throw badRequest('github_invalid_request', (error.details.join(' ') || error.message).slice(0, 300))
      }
      if ((error.status === 403 && !/rate limit/i.test(error.message)) || error.status === 404) {
        throw forbidden(
          'github_repo_creation_refused',
          `GitHub didn't let you create a repository in ${owner}. You may not have the rights to.`,
        )
      }
    }
    return toHttpError(error)
  }
}

/** A new repo's name. GitHub takes the same characters, and not these two names. */
export const REPO_NAME_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/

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

/** Who the user's commits are by: their GitHub account, with its noreply address. */
const authorOf = (connection: { login: string; githubUserId: number }) => ({
  name: connection.login,
  email: `${connection.githubUserId}+${connection.login}@users.noreply.github.com`,
})

/** The same, or null while GitHub isn't connected. */
export const commitAuthor = async (userId: string) => {
  const connection = await getConnection(userId)
  return connection && authorOf(connection)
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
    author: authorOf(connection),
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
