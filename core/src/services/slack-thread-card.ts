import type { RunState } from '@lunal/shared'
import { env, slackEnabled } from '../config/env.js'
import type { SlackTaskBinding } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { slackApiRequest, SlackError } from '../lib/slack-client.js'
import { hashSlackChallengeToken } from '../lib/slack.js'
import { redactSlackPrivateValues, type SlackTaskInput, type SlackThreadAction } from '../lib/slack-task-input.js'
import { redactSecrets } from '../lib/redact-logs.js'
import { reconcileSlackCard, slackCardMetadata } from './slack-post-recovery.js'
import { enqueueSlackDelivery, SlackPostUncertain } from './slack-delivery.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { authorizeSlackAction } from './slack-auth-service.js'
import { authorizeSlackTaskInput, withSlackTaskToken } from './slack-task-routing.js'

import { activeAgentRequests } from './agent-run-service.js'
import { sendSlackWaitingNotices, slackRequestFingerprint } from './slack-input-notices.js'

type SyncOptions = { chatId?: string; force?: boolean }
const plain = (text: string) => ({ type: 'plain_text', text })

export const bindingSlackInput = (
  binding: Pick<SlackTaskBinding, 'channelId' | 'threadTs' | 'disconnectedThreadTs'>,
  scope: Pick<SlackTaskInput, 'teamId' | 'userId' | 'appId'>,
): SlackTaskInput => ({
  teamId: scope.teamId,
  userId: scope.userId,
  appId: scope.appId,
  channelId: binding.channelId,
  rootTs: binding.disconnectedThreadTs ?? binding.threadTs,
  sourceTs: binding.disconnectedThreadTs ?? binding.threadTs,
  isDm: binding.channelId.startsWith('D'),
  source: 'thread_control',
  text: '',
})

/** Existing DM bindings predate the recipient snapshot. Verify them once before reusing the conversation. */
export const authorizeBoundSlackInput = async (
  binding: Pick<SlackTaskBinding, 'id' | 'ownerId' | 'slackOwnerUserId'>,
  input: SlackTaskInput,
) => {
  if (input.isDm && binding.slackOwnerUserId && binding.slackOwnerUserId !== input.userId) return null
  const authorized = await authorizeSlackTaskInput(input, undefined, false, input.isDm && !binding.slackOwnerUserId)
  if (!authorized.allowed || authorized.lunalUserId !== binding.ownerId) return null
  if (input.isDm && !binding.slackOwnerUserId) {
    const pinned = await prisma.slackTaskBinding.updateMany({
      where: { id: binding.id, OR: [{ slackOwnerUserId: null }, { slackOwnerUserId: input.userId }] },
      data: { slackOwnerUserId: input.userId },
    })
    if (!pinned.count) return null
  }
  return authorized
}

const button = (binding: SlackTaskBinding, action_id: SlackThreadAction, label: string, messageId?: string) => ({
  type: 'button',
  action_id,
  value: [binding.id, binding.controlVersion, messageId].filter((part) => part !== undefined).join(':'),
  text: plain(label),
  ...(action_id === 'lunal_disconnect' && {
    confirm: {
      title: plain('Disconnect this thread?'),
      text: plain('Slack updates will stop. The task and its conversation will stay in Lunal.'),
      confirm: plain('Disconnect'),
      deny: plain('Cancel'),
    },
  }),
})

export const deliverSlackThreadCard = async (taskId: string, options: SyncOptions) => {
  const binding = await prisma.slackTaskBinding.findUnique({
    where: { taskId },
    include: { installation: { select: { slackTeamId: true, appId: true } } },
  })
  if (!binding || (options.chatId && binding.chatId !== options.chatId)) return
  const active = binding.activeThreadTs !== null
  if (!binding.cardTs && !active) return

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
  const authorization = await authorizeBoundSlackInput(binding, input)
  if (!authorization) return
  const chat = await prisma.taskChat.findFirst({
    where: { id: binding.chatId, taskId, task: { userId: binding.ownerId } },
    select: {
      status: true,
      messages: {
        where: { role: 'AGENT' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { id: true, status: true, run: true, content: true, phase: true },
      },
    },
  })
  if (!chat) return
  const reply = chat.messages[0]
  const canStop = active && chat.status === 'RUNNING' && reply?.status === 'RUNNING'
  const run = reply?.run as RunState | null | undefined
  const currentRequests = () =>
    activeAgentRequests(binding.chatId) ??
    (run?.status === 'running' && reply ? { runId: run.id, messageId: reply.id, waiting: run.waiting } : null)
  const live = currentRequests()
  const pending = canStop && !binding.mutedAt && live?.messageId === reply.id && live.waiting.length ? live : null
  const notify = async () => {
    if (!pending) return
    await sendSlackWaitingNotices(binding, input, authorization.versions, pending.runId, pending.waiting, (request) => {
      const latest = currentRequests()
      return (
        latest?.runId === pending.runId &&
        latest.waiting.some((waiting) => waiting.id === request.id && slackRequestFingerprint(waiting) === slackRequestFingerprint(request))
      )
    })
  }
  const state = !active
    ? 'Slack thread disconnected'
    : binding.mutedAt
      ? 'Slack updates muted'
      : pending
        ? 'Waiting for input'
        : canStop
          ? reply.phase && !run
            ? 'Starting'
            : 'Running'
          : reply?.status === 'FAILED'
            ? 'Failed'
            : run?.status === 'stopped' || (reply?.status === 'DONE' && !run && reply.content === 'Stopped.')
              ? 'Stopped'
              : reply?.status === 'DONE'
                ? 'Completed'
                : 'Ready'
  const summary =
    active && !binding.mutedAt && authorization.canPostSummary
      ? state === 'Completed'
        ? redactSecrets(redactSlackPrivateValues(reply?.content ?? ''))
            .trim()
            .slice(0, 900)
        : state === 'Failed'
          ? 'The run failed. Open Lunal for details.'
          : ''
      : ''
  const fingerprint = hashSlackChallengeToken(
    JSON.stringify([summary, binding.controlVersion, state, authorization.canSteer, canStop && !binding.mutedAt ? reply.id : '']),
  )
  if (!options.force && binding.cardTs && binding.cardFingerprint === fingerprint) {
    await notify()
    return
  }

  // Authorization and binding revisions can change while reading the status.
  const latest = await authorizeSlackAction({
    slackTeamId: input.teamId,
    slackUserId: input.userId,
    channelId: input.channelId,
    isDm: input.isDm,
    requiredScope: 'posting',
    expectedVersions: authorization.versions,
  })
  if (!latest.allowed || latest.lunalUserId !== binding.ownerId) return
  const current = await prisma.slackTaskBinding.findFirst({
    where: { id: binding.id, controlVersion: binding.controlVersion, cardTs: binding.cardTs },
    select: { id: true },
  })
  if (!current) return

  const url = new URL(`/tasks/${binding.taskId}`, env.WEB_ORIGINS[0]).href
  const title = binding.cardTs ? state : `Lunal task started. ${state}.`
  const elements: object[] = [{ type: 'button', action_id: 'lunal_open_task', text: plain('Open in Lunal'), url }]
  if (active) {
    if (authorization.canSteer) elements.push(button(binding, 'lunal_follow_up', 'Follow up'))
    if (canStop) elements.push(button(binding, 'lunal_stop', 'Stop', reply.id))
    elements.push(
      binding.mutedAt ? button(binding, 'lunal_unmute', 'Unmute') : button(binding, 'lunal_mute', 'Mute'),
      button(binding, 'lunal_disconnect', 'Disconnect'),
    )
  }
  const body = {
    channel: binding.channelId,
    text: `${title} Open in Lunal: ${url}`,
    mrkdwn: false,
    unfurl_links: false,
    unfurl_media: false,
    blocks: [
      { type: 'section', text: plain(title) },
      ...(summary ? [{ type: 'section', text: plain(summary) }] : []),
      { type: 'actions', elements },
    ],
  }
  try {
    if (binding.cardTs) {
      await withSlackTaskToken(authorization, (token) => slackApiRequest('chat.update', token, { body: { ...body, ts: binding.cardTs } }))
    } else {
      // A follow-up on a legacy binding and the initial acknowledgement can both
      // request a card. Claim the first post across processes.
      const lease = new Date()
      const claimed = await prisma.slackTaskBinding.updateMany({
        where: { id: binding.id, controlVersion: binding.controlVersion, cardTs: null, cardLeaseUntil: null },
        data: { cardLeaseUntil: lease },
      })
      if (!claimed.count) {
        if (binding.cardLeaseUntil) {
          const recovered = await reconcileSlackCard(input, authorization, binding.id)
          if (!recovered) throw new SlackPostUncertain()
          await prisma.slackTaskBinding.updateMany({
            where: { id: binding.id, cardTs: null, cardLeaseUntil: binding.cardLeaseUntil },
            data: { cardTs: recovered, cardLeaseUntil: null },
          })
          await syncSlackThreadCard(taskId)
        }
        return
      }
      const posted = await withSlackTaskToken(authorization, (token) =>
        slackApiRequest<{ ts: string }>('chat.postMessage', token, {
          body: { ...body, thread_ts: binding.threadTs, metadata: slackCardMetadata(binding.id) },
        }),
      ).catch(async (error: unknown) => {
        // An explicit rejection didn't create a card. An ambiguous failure keeps
        // the lease so duplicate deliveries don't immediately post again.
        if (error instanceof SlackError && error.status < 500) {
          await prisma.slackTaskBinding.updateMany({ where: { id: binding.id, cardLeaseUntil: lease }, data: { cardLeaseUntil: null } })
          throw error
        }
        // The next worker reconciles the persisted reservation before attempting delivery.
        throw error
      })
      if (typeof posted.ts !== 'string' || !/^\d+\.\d+$/.test(posted.ts)) throw new SlackPostUncertain()
      await prisma.slackTaskBinding.updateMany({
        where: { id: binding.id, cardTs: null, cardLeaseUntil: lease },
        data: { cardTs: posted.ts, cardLeaseUntil: null },
      })
    }
    await prisma.slackTaskBinding.updateMany({
      where: { id: binding.id, controlVersion: binding.controlVersion },
      data: { cardFingerprint: fingerprint },
    })
  } finally {
    if (active && !binding.mutedAt) {
      const { scheduleSlackPullRequests } = await import('./slack-pull-requests.js')
      await scheduleSlackPullRequests(taskId)
    }
    await notify()
  }
}

export const syncSlackThreadCard = async (taskId: string, options: SyncOptions = {}) => {
  if (!slackEnabled) return
  const binding = await prisma.slackTaskBinding.findUnique({ where: { taskId }, select: { chatId: true } })
  if (!binding || (options.chatId && options.chatId !== binding.chatId)) return
  const scope = `card:${taskId}`
  // A normal projection may coalesce with other normal projections, but it must
  // not replace an explicit redraw of a card whose saved fingerprint looks current.
  const key = options.force ? `${scope}:force` : scope
  await enqueueSlackDelivery('card', key, scope, { taskId, force: options.force }, { coalesce: true })
}

export const refreshSlackThreadCard = (taskId: string, chatId: string) => {
  void syncSlackThreadCard(taskId, { chatId }).catch((error: unknown) => logSlackTaskFailure('thread status', taskId, error))
}
