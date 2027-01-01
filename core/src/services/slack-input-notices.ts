import type { SlackAuthorizationVersions, UserRequest } from '@lunal/shared'
import { env } from '../config/env.js'
import type { SlackTaskBinding } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { SlackError, slackApiRequest } from '../lib/slack-client.js'
import { redactSlackPrivateValues, type SlackTaskInput } from '../lib/slack-task-input.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { hashSlackChallengeToken } from '../lib/slack.js'
import { authorizeSlackAction } from './slack-auth-service.js'
import { authorizeSlackTaskInput, withSlackTaskToken, type SlackTaskConnection } from './slack-task-routing.js'

export const SLACK_CLARIFICATION_ACTION = 'lunal_answer_question'
export const SLACK_CLARIFICATION_MODAL = 'lunal_answer_question'
export const SLACK_MAX_CHOICES = 100
export const SLACK_MAX_ANSWERS = 50
export const SLACK_MAX_ANSWER_LENGTH = 3000

export const slackInputLink = (binding: Pick<SlackTaskBinding, 'taskId' | 'chatId'>, runId: string, requestId: string) => {
  const url = new URL(`/tasks/${binding.taskId}`, env.WEB_ORIGINS[0]).href
  return `${url}?${new URLSearchParams({ chat: binding.chatId, run: runId, request: requestId })}`
}

export const slackRequestFingerprint = (request: UserRequest) => hashSlackChallengeToken(JSON.stringify(request))

export const canAnswerInSlack = (request: UserRequest) =>
  request.kind !== 'permission' &&
  redactSlackPrivateValues(request.question).length <= 2900 &&
  (request.kind === 'text' ||
    (request.options.length > 0 &&
      request.options.length <= SLACK_MAX_CHOICES &&
      request.options.every(({ id, label }) => id.length > 0 && id.length <= 500 && redactSlackPrivateValues(label).length <= 70) &&
      new Set(request.options.map(({ id }) => id)).size === request.options.length))

const privateChannel = async (input: SlackTaskInput, authorization: SlackTaskConnection & { versions: SlackAuthorizationVersions }) => {
  if (input.isDm) return input.channelId
  const dm = await authorizeSlackAction({
    slackTeamId: input.teamId,
    slackUserId: input.userId,
    isDm: true,
    requiredScope: 'dms',
    expectedVersions: { ...authorization.versions, channelPolicyVersion: null },
  })
  if (!dm.allowed) return null
  try {
    const result = await withSlackTaskToken(authorization, (token) =>
      slackApiRequest<{ channel?: { id?: string } }>('conversations.open', token, {
        body: { users: input.userId },
        timeoutMs: 3000,
      }),
    )
    const id = result.channel?.id
    return id && /^D[A-Z0-9]+$/.test(id) ? id : null
  } catch (error) {
    if (error instanceof SlackError && error.isRevokedToken) throw error
    return null
  }
}

/** Public card text has no question or approval details. Only the owner gets an action. */
export const sendSlackWaitingNotices = async (
  binding: SlackTaskBinding,
  input: SlackTaskInput,
  expectedVersions: SlackAuthorizationVersions,
  runId: string,
  requests: readonly UserRequest[],
  stillPending: (request: UserRequest) => boolean,
) => {
  const fresh = () =>
    prisma.slackTaskBinding.findFirst({
      where: { id: binding.id, activeThreadTs: binding.threadTs, mutedAt: null, controlVersion: binding.controlVersion },
      select: { id: true },
    })
  if (!(await fresh())) return
  const allowed = await authorizeSlackTaskInput(input, expectedVersions, true)
  if (!allowed.allowed || allowed.lunalUserId !== binding.ownerId) return

  let dmChannel: string | null | undefined
  for (const request of requests) {
    if (!request.id || request.id.length > 500 || !stillPending(request) || !(await fresh())) continue
    const [notice] = await prisma.slackInputNotice.createManyAndReturn({
      data: {
        bindingId: binding.id,
        runId,
        requestId: request.id,
        requestFingerprint: slackRequestFingerprint(request),
        slackUserId: input.userId,
        linkId: allowed.versions.identityLinkId,
        linkVersion: allowed.versions.identityLinkVersion,
      },
      skipDuplicates: true,
      select: { id: true },
    })
    if (!notice) continue

    try {
      if (dmChannel === undefined) dmChannel = await privateChannel(input, allowed)
      const current = await authorizeSlackTaskInput(input, allowed.versions, true)
      if (!current.allowed || current.lunalUserId !== binding.ownerId || !stillPending(request) || !(await fresh())) {
        await prisma.slackInputNotice.deleteMany({ where: { id: notice.id } })
        continue
      }
      const text = request.kind === 'permission' ? 'Your Lunal task is waiting for a tool approval.' : 'Your Lunal task needs an answer.'
      const action = canAnswerInSlack(request)
        ? { action_id: SLACK_CLARIFICATION_ACTION, value: notice.id, text: { type: 'plain_text', text: 'Answer in Slack' } }
        : {
            action_id: 'lunal_review_input',
            url: slackInputLink(binding, runId, request.id),
            text: { type: 'plain_text', text: 'Review in Lunal' },
          }
      await withSlackTaskToken(current, (token) =>
        slackApiRequest(dmChannel ? 'chat.postMessage' : 'chat.postEphemeral', token, {
          timeoutMs: 4000,
          body: {
            channel: dmChannel ?? binding.channelId,
            ...(input.isDm || !dmChannel ? { thread_ts: binding.threadTs } : {}),
            ...(dmChannel ? { unfurl_links: false, unfurl_media: false } : { user: input.userId }),
            text,
            blocks: [
              { type: 'section', text: { type: 'plain_text', text } },
              { type: 'actions', elements: [{ type: 'button', ...action }] },
            ],
          },
        }),
      )
    } catch (error) {
      // Slack can accept a post whose response was lost. Keep that reservation
      // to avoid a second private notification until durable delivery is added.
      if (error instanceof SlackError && error.status < 500) {
        await prisma.slackInputNotice.deleteMany({ where: { id: notice.id } })
      }
      logSlackTaskFailure('private request notification', notice.id, error)
      if (error instanceof SlackError && error.status === 429) throw error
      if (error instanceof SlackError && error.isRevokedToken) break
    }
  }
}
