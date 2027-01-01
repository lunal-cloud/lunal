import { githubRequest } from '../lib/github.js'
import { REPO_PATTERN, userToken } from './github-service.js'
import type { SandboxRepo } from './repo-service.js'

export type PullReference = { repository: string; number: number; headRepository: string; headBranch: string }
type Repository = { nameWithOwner: string; visibility: 'PUBLIC' | 'PRIVATE' | 'INTERNAL' }
type PullRequest = {
  number: number
  repository: Repository
  headRepository: Repository | null
  headRefName: string
  headRefOid: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  commits: { nodes: Array<{ commit: { oid: string; statusCheckRollup: { state: string } | null } }> }
}

const pullUrl = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d{1,9})\/?$/i
const matches = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Branch discovery is bounded and only applies to a task-specific work branch. */
export const pullCandidates = async (token: string, repo: SandboxRepo): Promise<PullReference[]> => {
  if (!REPO_PATTERN.test(repo.fullName) || !repo.branch) return []
  const repository = repo.fullName.toLowerCase()
  const reference = repo.pullRequestUrl?.match(pullUrl)
  const explicit =
    reference && REPO_PATTERN.test(reference[1])
      ? [{ repository: reference[1].toLowerCase(), number: Number(reference[2]), headRepository: repository, headBranch: repo.branch }]
      : []
  if (repo.branch === repo.baseBranch) return explicit
  const params = new URLSearchParams({ state: 'all', head: `${repository.split('/')[0]}:${repo.branch}`, per_page: '10' })
  const candidates = await githubRequest<Array<{ number: number }>>(`/repos/${repository}/pulls?${params}`, token)
  return [
    ...explicit,
    ...candidates
      .filter(({ number }) => Number.isSafeInteger(number) && number > 0)
      .map(({ number }) => ({ repository, number, headRepository: repository, headBranch: repo.branch })),
  ]
}

const query = `query SlackPullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number repository { nameWithOwner visibility } headRepository { nameWithOwner visibility }
      headRefName headRefOid isDraft state reviewDecision
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
    }
  }
}`

export const verifiedPullStatus = async (token: string, reference: PullReference) => {
  const [owner, name] = reference.repository.split('/')
  const response = await githubRequest<{
    data?: { repository: { pullRequest: PullRequest | null } | null }
    errors?: unknown[]
  }>('/graphql', token, { method: 'POST', body: { query, variables: { owner, name, number: reference.number } } })
  if (response.errors?.length) throw new Error('GitHub could not verify this pull request.')
  const pr = response.data?.repository?.pullRequest
  if (
    !pr ||
    pr.number !== reference.number ||
    !matches(pr.repository.nameWithOwner, reference.repository) ||
    !pr.headRepository ||
    !matches(pr.headRepository.nameWithOwner, reference.headRepository) ||
    pr.headRefName !== reference.headBranch
  )
    return null
  const commit = pr.commits.nodes.at(-1)?.commit
  return {
    public: pr.repository.visibility === 'PUBLIC' && pr.headRepository.visibility === 'PUBLIC',
    sha: pr.headRefOid,
    state: pr.isDraft && pr.state === 'OPEN' ? 'DRAFT' : pr.state,
    review: pr.reviewDecision,
    checks: commit?.oid === pr.headRefOid ? (commit.statusCheckRollup?.state ?? null) : null,
  }
}

export { userToken as slackGitHubToken }
