import { GitHubError } from '../lib/github.js'
import { env } from '../config/env.js'
import type { SlackPullRequest } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { SlackError, slackApiRequest } from '../lib/slack-client.js'
import { authorizeSlackAction } from './slack-auth-service.js'
import { reconcileSlackCard, slackCardMetadata } from './slack-post-recovery.js'
import { enqueueSlackDelivery } from './slack-delivery.js'
import { pullCandidates, slackGitHubToken, verifiedPullStatus, type PullReference } from './slack-github-status.js'
import { withSlackTaskToken } from './slack-task-routing.js'
import { authorizeBoundSlackInput, bindingSlackInput } from './slack-thread-card.js'
import { sandboxRepos } from './repo-service.js'

const REFRESH_MS = 120_000
const RETENTION_MS = 7 * 86_400_000
const MAX_CARDS = 10
const plain = (text: string) => ({ type: 'plain_text', text })
const nextCheck = (taskId: string, delayMs = 0) => {
  const key = `pull_requests:${taskId}`
  return enqueueSlackDelivery(
    'pull_requests',
    key,
    key,
    { taskId },
    {
      coalesce: true,
      availableAt: new Date(Date.now() + delayMs),
    },
  )
}

export const scheduleSlackPullRequests = nextCheck

export const refreshSlackPullRequests = async (taskId: string) => {
  const binding = await prisma.slackTaskBinding.findUnique({
    where: { taskId },
    include: {
      installation: { select: { slackTeamId: true, appId: true } },
      task: { select: { userId: true, sandbox: { select: { repos: true } } } },
      chat: { select: { status: true, messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } } } },
      pullRequests: { take: MAX_CARDS, orderBy: { createdAt: 'asc' } },
    },
  })
  if (!binding?.activeThreadTs || binding.mutedAt || binding.task.userId !== binding.ownerId) return
  const link = await prisma.slackIdentityLink.findUnique({
    where: { installationId_userId: { installationId: binding.installationId, userId: binding.ownerId } },
    select: { slackUserId: true },
  })
  if (!link) return
  const input = bindingSlackInput(binding, {
    teamId: binding.installation.slackTeamId,
    userId: link.slackUserId,
    appId: binding.installation.appId ?? undefined,
  })
  const auth = await authorizeBoundSlackInput(binding, input)
  if (!auth) return
  const allowedPost = auth.canPostSummary
  const expiresAt = (binding.chat.messages[0]?.createdAt ?? binding.createdAt).getTime() + RETENTION_MS
  const withinRetention = Date.now() < expiresAt
  const repos = binding.task.sandbox ? sandboxRepos(binding.task.sandbox) : []

  const fresh = async () => {
    const current = await authorizeSlackAction({
      slackTeamId: input.teamId,
      slackUserId: input.userId,
      channelId: input.channelId,
      isDm: input.isDm,
      requiredScope: 'posting',
      expectedVersions: auth.versions,
    })
    return (
      current.allowed &&
      current.lunalUserId === binding.ownerId &&
      Boolean(
        await prisma.slackTaskBinding.findFirst({
          where: { id: binding.id, activeThreadTs: binding.activeThreadTs, mutedAt: null, controlVersion: binding.controlVersion },
          select: { id: true },
        }),
      )
    )
  }

  const cards = new Map<string, { ref: PullReference; row?: SlackPullRequest }>()
  const keyFor = ({ repository, number }: PullReference) => `${repository}#${number}`
  for (const row of binding.pullRequests) cards.set(keyFor(row), { ref: row, row })
  let retryAfterMs = 0
  let upstreamFailed = false
  const offline = (error: unknown) => {
    upstreamFailed = true
    if (error instanceof GitHubError && (error.status === 429 || error.status === 403)) {
      retryAfterMs = Math.max(retryAfterMs, error.retryAfterMs ?? 5 * REFRESH_MS)
    }
    return null
  }
  let token: string | undefined
  if (allowedPost && withinRetention) {
    token = await slackGitHubToken(binding.ownerId).catch(() => undefined)
    if (token && cards.size < MAX_CARDS) {
      for (const repo of repos.slice(0, MAX_CARDS)) {
        if (retryAfterMs) break
        const candidates = (await pullCandidates(token, repo).catch(offline)) ?? []
        for (const ref of candidates) {
          if (cards.size >= MAX_CARDS) break
          if (!cards.has(keyFor(ref))) cards.set(keyFor(ref), { ref })
        }
      }
    }
  }

  let unfinished = false
  const taskUrl = new URL(`/tasks/${taskId}`, env.WEB_ORIGINS[0]).href
  for (const { ref, row } of cards.values()) {
    if (allowedPost && !withinRetention) continue
    if (allowedPost && row?.terminal) continue
    const status = token && !retryAfterMs ? await verifiedPullStatus(token, ref).catch(offline) : null
    const visible = status && (input.isDm || status.public)
    if (!visible && !row?.cardTs) continue
    if (!(await fresh())) return
    const saved =
      row ??
      (await prisma.slackPullRequest.create({
        data: {
          bindingId: binding.id,
          repository: ref.repository,
          number: ref.number,
          headRepository: ref.headRepository,
          headBranch: ref.headBranch,
        },
      }))
    const terminal = Boolean(visible && (status.state === 'MERGED' || status.state === 'CLOSED'))
    const label = visible
      ? `GitHub PR #${ref.number} · ${status.state}\nChecks: ${status.checks ?? 'Unknown'} · Review: ${status.review ?? 'Unknown'}\nHead: ${status.sha.slice(0, 12)}`
      : `GitHub PR status: Unknown${saved.lastCheckedAt ? `\nLast checked: ${saved.lastCheckedAt.toISOString()}` : ''}`
    const fingerprint = JSON.stringify([label, visible, terminal])
    if (saved.cardFingerprint !== fingerprint) {
      const elements = [{ type: 'button', action_id: 'lunal_open_task', text: plain('Open in Lunal'), url: taskUrl }]
      if (visible)
        elements.unshift({
          type: 'button',
          action_id: 'lunal_open_verified_pr',
          text: plain('Open on GitHub'),
          url: `https://github.com/${ref.repository}/pull/${ref.number}`,
        })
      const body = {
        channel: binding.channelId,
        text: label,
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
        blocks: [
          { type: 'section', text: plain(label) },
          { type: 'actions', elements },
        ],
      }
      if (!(await fresh())) return
      const cardTs = saved.cardTs ?? (saved.postStartedAt ? await reconcileSlackCard(input, auth, saved.id) : null)
      if (cardTs) {
        if (!saved.cardTs) await prisma.slackPullRequest.update({ where: { id: saved.id }, data: { cardTs } })
        if (!(await fresh())) return
        await withSlackTaskToken(auth, (slackToken) =>
          slackApiRequest('chat.update', slackToken, {
            body: { ...body, ts: cardTs },
          }),
        )
      } else {
        const claimed = await prisma.slackPullRequest.updateMany({
          where: { id: saved.id, cardTs: null, postStartedAt: null },
          data: { postStartedAt: new Date() },
        })
        if (!claimed.count) continue
        try {
          const response = await withSlackTaskToken(auth, (slackToken) =>
            slackApiRequest<{ ts?: string }>('chat.postMessage', slackToken, {
              body: { ...body, thread_ts: binding.activeThreadTs, metadata: slackCardMetadata(saved.id) },
            }),
          )
          if (!response.ts || !/^\d+\.\d+$/.test(response.ts)) throw new Error('Slack did not confirm the card timestamp.')
          await prisma.slackPullRequest.update({ where: { id: saved.id }, data: { cardTs: response.ts } })
        } catch (error) {
          if (error instanceof SlackError && error.status < 500) {
            await prisma.slackPullRequest.update({ where: { id: saved.id }, data: { postStartedAt: null } })
            throw error
          }
          throw error
        }
      }
      await prisma.slackPullRequest.update({ where: { id: saved.id }, data: { cardFingerprint: fingerprint, terminal } })
    }
    if (visible) await prisma.slackPullRequest.update({ where: { id: saved.id }, data: { lastCheckedAt: new Date() } })
    if (!terminal) unfinished = true
  }

  if (allowedPost && withinRetention && (unfinished || binding.chat.status === 'RUNNING' || binding.pullRequests.length === 0)) {
    await nextCheck(taskId, Math.min(RETENTION_MS, Math.max(retryAfterMs, token && !upstreamFailed ? REFRESH_MS : 5 * REFRESH_MS)))
  }
}
