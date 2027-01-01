import type { RequestReply, RunState, UserRequest } from '@lunal/shared'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { slackApiRequest } from '../lib/slack-client.js'
import { redactSlackPrivateValues, type parseSlackTaskInteraction, type SlackTaskInput } from '../lib/slack-task-input.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { SlackDaemonNotLocal } from './slack-delivery.js'
import { daemonStatus } from './daemon-gateway.js'
import { activeAgentRequests } from './agent-run-service.js'
import {
  canAnswerInSlack,
  SLACK_CLARIFICATION_MODAL,
  SLACK_MAX_ANSWER_LENGTH,
  SLACK_MAX_ANSWERS,
  slackInputLink,
  slackRequestFingerprint,
} from './slack-input-notices.js'
import { authorizeSlackTaskInput, slackTaskInstallation, withSlackTaskToken } from './slack-task-routing.js'
import { bindingSlackInput } from './slack-thread-card.js'
import { answerAgent } from './task-service.js'

type Scope = Pick<SlackTaskInput, 'teamId' | 'appId' | 'userId'>
type Submission = Extract<NonNullable<ReturnType<typeof parseSlackTaskInteraction>>, { type: 'view_submission' }>
type AnswerView = Extract<Submission['view'], { callback_id: typeof SLACK_CLARIFICATION_MODAL }>
type Fields = NonNullable<AnswerView['state']['values']['answer']>['value']

const plain = (text: string) => ({ type: 'plain_text', text })
const modal = (text: string, url?: string) => ({
  type: 'modal',
  title: plain('Answer Lunal'),
  blocks: [
    { type: 'section', text: plain(text) },
    ...(url ? [{ type: 'actions', elements: [{ type: 'button', action_id: 'lunal_open_input', text: plain('Open in Lunal'), url }] }] : []),
  ],
})

const loadPending = async (noticeId: string, scope: Scope) => {
  const installation = await slackTaskInstallation(scope)
  if (!installation) return null
  const notice = await prisma.slackInputNotice.findUnique({
    where: { id: noticeId },
    include: { binding: { include: { task: { select: { archivedAt: true, sandboxId: true } } } } },
  })
  if (!notice || notice.slackUserId !== scope.userId || notice.binding.installationId !== installation.installation.id) return null
  const { binding } = notice
  if (binding.activeThreadTs !== binding.threadTs || binding.task.archivedAt) return null
  const input = bindingSlackInput(binding, scope)
  const allowed = await authorizeSlackTaskInput(input, undefined, true)
  if (
    !allowed.allowed ||
    allowed.lunalUserId !== binding.ownerId ||
    allowed.versions.identityLinkId !== notice.linkId ||
    allowed.versions.identityLinkVersion !== notice.linkVersion
  )
    return null
  const live = activeAgentRequests(binding.chatId)
  const persisted = !live
    ? await prisma.taskMessage.findFirst({
        where: { chatId: binding.chatId, status: 'RUNNING', role: 'AGENT' },
        select: { run: true },
        orderBy: { createdAt: 'desc' },
      })
    : null
  const run = persisted?.run as RunState | null | undefined
  const snapshot = live ?? (run?.status === 'running' ? { runId: run.id, waiting: run.waiting } : null)
  const request = snapshot?.runId === notice.runId && snapshot.waiting.find(({ id }) => id === notice.requestId)
  if (
    !request ||
    request.kind === 'permission' ||
    slackRequestFingerprint(request) !== notice.requestFingerprint ||
    !canAnswerInSlack(request)
  ) {
    return null
  }
  return { binding, notice, request, allowed, input }
}

const form = (id: string, request: Exclude<UserRequest, { kind: 'permission' }>) => {
  const question = redactSlackPrivateValues(request.question).trim()
  const element =
    request.kind === 'text'
      ? { type: 'plain_text_input', action_id: 'value', multiline: true, max_length: SLACK_MAX_ANSWER_LENGTH }
      : {
          type: request.multiple ? 'multi_static_select' : 'static_select',
          action_id: 'value',
          placeholder: plain('Choose an answer'),
          ...(request.multiple && { max_selected_items: Math.min(SLACK_MAX_ANSWERS, request.options.length) }),
          options: request.options.map(({ label }, index) => ({
            text: plain(`${index + 1}. ${redactSlackPrivateValues(label)}`.slice(0, 75)),
            value: String(index),
          })),
        }
  const view = modal(question || 'The agent has a question.')
  return {
    ...view,
    submit: plain('Send answer'),
    callback_id: SLACK_CLARIFICATION_MODAL,
    private_metadata: id,
    blocks: [...view.blocks, { type: 'input', block_id: 'answer', label: plain('Your answer'), element }],
  }
}

const stale = 'This request is no longer available here. It may have been answered, ended, or your access changed.'

const findPending = (noticeId: string, scope: Scope) =>
  loadPending(noticeId, scope).catch((error: unknown) => {
    logSlackTaskFailure('load pending clarification', noticeId, error)
    return null
  })

export const openSlackClarification = async (triggerId: string, noticeId: string, scope: Scope) => {
  const connection = await slackTaskInstallation(scope)
  if (!connection) return
  const opened = await withSlackTaskToken(connection, (token) =>
    slackApiRequest<{ view: { id: string } }>('views.open', token, {
      timeoutMs: 2300,
      body: { trigger_id: triggerId, view: modal('Loading the pending question…') },
    }),
  )
  const target = await findPending(noticeId, scope)
  await withSlackTaskToken(connection, (token) =>
    slackApiRequest('views.update', token, {
      body: { view_id: opened.view.id, view: target ? form(noticeId, target.request) : modal(stale) },
    }),
  )
}

export const slackClarificationAcknowledgement = (view: AnswerView) => {
  const field = view.state.values.answer?.value
  const hasText = !!field?.value?.trim()
  const hasChoice = !!(field?.selected_option || field?.selected_options?.length)
  if (hasText === hasChoice || (field?.value?.length ?? 0) > SLACK_MAX_ANSWER_LENGTH) {
    return { response_action: 'errors', errors: { answer: 'Enter or select an answer.' } } as const
  }
  return { response_action: 'update', view: modal('Sending your answer…') } as const
}

const replyFor = (request: Exclude<UserRequest, { kind: 'permission' }>, field: Fields | undefined): RequestReply | null => {
  if (request.kind === 'text') {
    const text = field?.value?.trim()
    return text && text.length <= SLACK_MAX_ANSWER_LENGTH && !field?.selected_option && !field?.selected_options?.length
      ? { kind: 'text', text }
      : null
  }
  if (field?.value?.trim() || (request.multiple ? field?.selected_option : field?.selected_options?.length)) return null
  const values = request.multiple ? field?.selected_options : field?.selected_option ? [field.selected_option] : []
  if (!values?.length || values.length > SLACK_MAX_ANSWERS) return null
  const selected = values.map(({ value }) => (/^\d{1,2}$/.test(value) ? request.options[Number(value)]?.id : undefined))
  if (selected.some((id) => !id) || selected.length !== new Set(selected).size) return null
  return { kind: 'choice', chosen: selected.filter((id): id is string => id !== undefined) }
}

const respondingViews = new Set<string>()

export const submitSlackClarification = async (view: AnswerView, scope: Scope) => {
  if (respondingViews.has(view.id)) return
  respondingViews.add(view.id)
  try {
    const connection = await slackTaskInstallation(scope)
    if (!connection) return
    let outcome = modal(stale)
    const target = await findPending(view.private_metadata, scope)
    if (target) {
      const sandboxId = target.binding.task.sandboxId
      if (!sandboxId || !daemonStatus(sandboxId).connected || !activeAgentRequests(target.binding.chatId)) throw new SlackDaemonNotLocal()
      const url = slackInputLink(target.binding, target.notice.runId, target.notice.requestId)
      const reply = replyFor(target.request, view.state.values.answer?.value)
      if (reply) {
        try {
          const latest = await authorizeSlackTaskInput(target.input, target.allowed.versions, true)
          if (latest.allowed && latest.lunalUserId === target.binding.ownerId) {
            const stillBound = await prisma.slackTaskBinding.findFirst({
              where: { id: target.binding.id, activeThreadTs: target.binding.threadTs, ownerId: latest.lunalUserId },
              select: { id: true },
            })
            if (stillBound) {
              await answerAgent(latest.lunalUserId, target.binding.taskId, target.binding.chatId, target.notice.requestId, reply, {
                runId: target.notice.runId,
                clarificationOnly: true,
              })
              outcome = modal('Answer sent to your Lunal task.', url)
            }
          }
        } catch (error) {
          if (error instanceof HttpError && error.code === 'request_gone') outcome = modal(stale, url)
          else if (error instanceof HttpError && error.code === 'slack_reply_unavailable') outcome = modal(error.message, url)
          else {
            logSlackTaskFailure('clarification reply', target.notice.id, error)
            outcome = modal('Lunal could not confirm the answer. Open Lunal to check whether the question is still pending.', url)
          }
        }
      } else {
        outcome = modal('That answer is no longer available. Open the task to see the pending question.', url)
      }
    }
    await withSlackTaskToken(connection, (token) => slackApiRequest('views.update', token, { body: { view_id: view.id, view: outcome } }))
  } finally {
    respondingViews.delete(view.id)
  }
}
