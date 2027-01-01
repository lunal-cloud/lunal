import type { SlackAuthorizationVersions, SlackMessageContext } from '@lunal/shared'
import { z } from 'zod'
import { slackApiRequest, SlackError } from '../lib/slack-client.js'
import {
  extractSlackMessageText,
  redactSlackPrivateValues,
  slackFileCandidates,
  slackMessage,
  slackMessageAuthor,
  type SlackFileCandidate,
  type SlackTaskInput,
} from '../lib/slack-task-input.js'
import { authorizeSlackAction } from './slack-auth-service.js'
import { authorizeSlackTaskInput, withSlackTaskToken, type SlackTaskSelection } from './slack-task-routing.js'

export type SlackTaskAuthorization = Extract<Awaited<ReturnType<typeof authorizeSlackTaskInput>>, { allowed: true }>
export type SlackContextPreview = {
  context: SlackMessageContext
  files: SlackFileCandidate[]
  omissions: string[]
  retryAt?: number
  retryable?: boolean
  routeHint?: SlackTaskSelection
}

export const authorizeSlackImport = (
  input: SlackTaskInput,
  versions: SlackAuthorizationVersions,
  capability: 'context' | 'files',
  isPrivateChannel?: boolean,
) =>
  authorizeSlackAction({
    slackTeamId: input.teamId,
    slackUserId: input.userId,
    channelId: input.channelId,
    isDm: input.isDm,
    expectedVersions: versions,
    isPrivateChannel,
    requireContext: capability === 'context',
    requireFileImport: capability === 'files',
  })

export const slackImportFailure = (error: unknown, subject: string) => {
  if (error instanceof SlackError && (error.status === 429 || error.code === 'ratelimited')) {
    const seconds = Math.max(1, Math.ceil(error.retryAfterSec ?? 60))
    return {
      message: `${subject}: Slack is rate-limiting requests. Retry in ${seconds}s.`,
      retryAt: Date.now() + seconds * 1000,
      retryable: true,
    }
  }
  const code = error instanceof SlackError ? error.code : ''
  if (code === 'missing_scope' || code === 'not_allowed_token_type') {
    return { message: `${subject}: this Slack installation lacks permission to read it.` }
  }
  if (['thread_not_found', 'message_not_found', 'file_deleted', 'file_not_found'].includes(code)) {
    return { message: `${subject}: it was deleted or is no longer accessible.` }
  }
  return {
    message: `${subject}: Slack could not provide it.`,
    retryable: !(error instanceof SlackError) || error.status >= 500,
  }
}

const threadPage = z.object({
  messages: z.array(z.unknown()),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
})
const MAX_THREAD_CHARS = 12_000
const MAX_REPLIES = 10
const THREAD_FETCH_LIMIT = 15
const MAX_FILE_CHOICES = 50

export const slackContextVisibility = (authorization: SlackTaskAuthorization) => {
  const visibility = authorization.channel?.historyVisibility
  return visibility === undefined ? undefined : visibility === 'private'
}

type Quote = { ts: string; text: string; author?: SlackTaskInput['sourceAuthor'] }
const mention = /<@([UW][A-Z0-9]+)(?:\|([^<>]+))?>/g

const clean = (name: string) =>
  redactSlackPrivateValues(name)
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)

const nameQuotes = (quotes: Quote[], knownNames = new Map<string, string>()) => {
  let nextMember = 1
  const member = (id: string) => {
    const name = knownNames.get(id) || `Slack member ${nextMember++}`
    knownNames.set(id, name)
    return name
  }
  for (const { author } of quotes) {
    if (author?.id && author.name && !knownNames.has(author.id)) knownNames.set(author.id, clean(author.name))
  }
  return quotes.map(({ ts, text, author }) => ({
    ts,
    text: redactSlackPrivateValues(text).replace(mention, (_match, id: string) => `@${member(id)}`),
    speaker: author?.id ? member(author.id) : author?.name ? clean(author.name) : author?.bot ? 'Slack app' : 'Slack author',
  }))
}

const selectedQuote = (input: SlackTaskInput): Quote => ({ ts: input.sourceTs, text: input.text, author: input.sourceAuthor })
export const selectedSlackContext = (input: SlackTaskInput): SlackMessageContext | undefined =>
  input.source === 'shortcut' && input.text
    ? {
        channelId: input.channelId,
        threadTs: input.rootTs,
        messages: nameQuotes([selectedQuote(input)]).map((quote) => ({ ...quote, text: quote.text.slice(0, MAX_THREAD_CHARS) })),
      }
    : undefined

type SlackMessage = z.infer<typeof slackMessage>
const threadMessages = (page: z.infer<typeof threadPage>, input: SlackTaskInput) => {
  const messages = new Map<string, SlackMessage>()
  const removed = new Set<string>()
  // Some responses include the parent in addition to the requested replies.
  for (const raw of page.messages.slice(0, THREAD_FETCH_LIMIT + 1)) {
    const parsed = slackMessage.safeParse(raw)
    if (!parsed.success) continue
    const item = parsed.data
    if (item.subtype === 'message_deleted' || item.subtype === 'tombstone') {
      removed.add(item.deleted_ts ?? item.ts)
      continue
    }
    if (
      ((item.ts === input.rootTs && !item.thread_ts) || item.thread_ts === input.rootTs) &&
      (input.source === 'shortcut' || item.ts <= input.sourceTs)
    )
      messages.set(item.ts, item)
  }
  for (const ts of removed) messages.delete(ts)
  return { messages, removed }
}

const pageIncomplete = (page: z.infer<typeof threadPage>) => Boolean(page.has_more || page.response_metadata?.next_cursor)

const readSlackNames = async (quotes: Quote[], input: SlackTaskInput, authorization: SlackTaskAuthorization) => {
  const names = new Map<string, string>()
  if (!authorization.installation.grantedScopes?.includes('users:read')) return names
  const ids = new Set<string>()
  for (const { author } of quotes) {
    if (author?.id && /^[UW]/.test(author.id)) ids.add(author.id)
  }
  for (const { text } of quotes) {
    if (ids.size >= 8) break
    for (const [, id] of text.matchAll(mention)) {
      if (id) ids.add(id)
      if (ids.size >= 8) break
    }
  }
  if (!ids.size) return names
  const allowed = await authorizeSlackImport(input, authorization.versions, 'context', slackContextVisibility(authorization))
  if (!allowed.allowed) return names
  await Promise.all(
    [...ids].slice(0, 8).map(async (id) => {
      try {
        const { user } = await withSlackTaskToken(authorization, (token) =>
          slackApiRequest<{ user?: { id?: string; name?: string; profile?: { display_name?: string } } }>('users.info', token, {
            timeoutMs: 1500,
            params: { user: id },
          }),
        )
        const name = user?.profile?.display_name || user?.name
        if (user?.id === id && typeof name === 'string' && name.trim()) names.set(id, clean(name))
      } catch {
        // The quote still has locally distinguishable speaker labels.
      }
    }),
  )
  return names
}

export const collectSlackContext = async (input: SlackTaskInput, authorization: SlackTaskAuthorization): Promise<SlackContextPreview> => {
  const context: SlackMessageContext = { channelId: input.channelId, threadTs: input.rootTs, messages: [] }
  const preview: SlackContextPreview = { context, files: [], omissions: [] }
  const files = new Map((input.files ?? []).map((file) => [file.id, file]))
  const messages = new Map<string, Quote>()
  if (input.source === 'shortcut') {
    messages.set(input.sourceTs, selectedQuote(input))
    if (input.unreadableContent) preview.omissions.push('The selected Slack message could not be read.')
  }
  if (input.hasAttachments && !files.size) preview.omissions.push('Slack did not provide selectable files on the initiating message.')

  let canReadNames = false
  const reportFailure = (error: unknown, subject: string) => {
    const failure = slackImportFailure(error, subject)
    preview.omissions.push(failure.message)
    if (failure.retryAt) preview.retryAt = Math.max(preview.retryAt ?? 0, failure.retryAt)
    if (failure.retryable) preview.retryable = true
  }
  const fetchPage = async (oldest?: string, latest?: string) => {
    const result = await withSlackTaskToken(authorization, (token) =>
      slackApiRequest('conversations.replies', token, {
        timeoutMs: 3500,
        params: {
          channel: input.channelId,
          ts: input.rootTs,
          oldest,
          latest,
          inclusive: 'true',
          limit: String(oldest ? 2 : THREAD_FETCH_LIMIT),
        },
      }),
    )
    return threadPage.parse(result)
  }
  const omitSelected = () => {
    messages.delete(input.sourceTs)
    files.clear()
  }

  if (input.source === 'shortcut' || input.rootTs !== input.sourceTs) {
    const allowed = await authorizeSlackImport(input, authorization.versions, 'context', slackContextVisibility(authorization))
    if (!allowed.allowed) {
      preview.omissions.push(allowed.message)
    } else {
      canReadNames = true
      try {
        const page = await fetchPage(undefined, input.source === 'shortcut' ? undefined : input.sourceTs)
        const partial = pageIncomplete(page)
        const { messages: thread, removed } = threadMessages(page, input)
        if (partial && input.source === 'shortcut' && !thread.has(input.sourceTs) && !removed.has(input.sourceTs)) {
          const current = await authorizeSlackImport(input, authorization.versions, 'context', slackContextVisibility(authorization))
          if (current.allowed) {
            try {
              // A page that didn't reach the selection tells us nothing about whether it still exists.
              const selectedPage = await fetchPage(input.sourceTs, input.sourceTs)
              const selected = threadMessages(selectedPage, input)
              const match = selected.messages.get(input.sourceTs)
              if (match) thread.set(input.sourceTs, match)
              else if (selected.removed.has(input.sourceTs) || !pageIncomplete(selectedPage)) removed.add(input.sourceTs)
              else preview.omissions.push('Slack did not return the selected message in the bounded lookup.')
            } catch (error) {
              if (error instanceof SlackError && ['thread_not_found', 'message_not_found'].includes(error.code)) removed.add(input.sourceTs)
              else reportFailure(error, 'Selected Slack message verification')
            }
          }
        }
        if (!thread.has(input.rootTs)) {
          preview.omissions.push(
            removed.has(input.rootTs)
              ? 'The thread’s root message was deleted.'
              : 'Slack did not return the root message in the available thread page.',
          )
        }
        if (removed.has(input.sourceTs) || (!partial && !thread.has(input.sourceTs))) {
          preview.omissions.push('The initiating Slack message was deleted or is no longer available in the thread.')
          omitSelected()
        }
        const recent = [...thread.values()]
          .filter(({ ts }) => ts !== input.rootTs && ts !== input.sourceTs)
          .sort((left, right) => right.ts.localeCompare(left.ts))
        if (partial || recent.length > MAX_REPLIES) preview.omissions.push('Some replies were outside Lunal’s thread import limit.')
        for (const message of new Set([thread.get(input.rootTs), thread.get(input.sourceTs), ...recent.slice(0, MAX_REPLIES)])) {
          if (!message) continue
          if (message.ts !== input.sourceTs || input.source === 'shortcut') {
            const extracted = extractSlackMessageText(message)
            if (extracted.unreadableContent) preview.omissions.push('A Slack message could not be read.')
            if (extracted.text) messages.set(message.ts, { ts: message.ts, text: extracted.text, author: slackMessageAuthor(message) })
          }
          for (const file of slackFileCandidates(message.files)) files.set(file.id, file)
        }
      } catch (error) {
        reportFailure(error, 'Thread history')
        if (error instanceof SlackError && ['thread_not_found', 'message_not_found'].includes(error.code)) omitSelected()
      }
    }
  }

  const ordered = [...new Set([input.sourceTs, input.rootTs, ...messages.keys()])].flatMap((ts) => {
    const quote = messages.get(ts)
    return quote?.text ? [{ ...quote, text: quote.text.slice(0, MAX_THREAD_CHARS) }] : []
  })
  const quotes = nameQuotes(ordered, canReadNames ? await readSlackNames(ordered, input, authorization) : undefined)
  let remaining = MAX_THREAD_CHARS
  for (const quote of quotes) {
    // Preserve room for the root when a large selected reply comes first, and never
    // let the root consume the selected reply's space.
    const limit =
      quote.ts === input.sourceTs && input.sourceTs !== input.rootTs && messages.has(input.rootTs)
        ? Math.min(remaining, MAX_THREAD_CHARS / 2)
        : remaining
    if ((messages.get(quote.ts)?.text.length ?? 0) > limit || quote.text.length > limit) {
      preview.omissions.push('Some messages were shortened or omitted to fit the context limit.')
    }
    if (limit) context.messages.push({ ...quote, text: quote.text.slice(0, limit) })
    remaining -= Math.min(quote.text.length, limit)
  }
  context.messages.sort((left, right) => left.ts.localeCompare(right.ts))
  if (files.size > MAX_FILE_CHOICES) preview.omissions.push('Some files were outside the file picker limit.')
  if (files.size) {
    const allowed = await authorizeSlackImport(input, authorization.versions, 'files')
    if (allowed.allowed) {
      preview.files = [...files.values()].slice(0, MAX_FILE_CHOICES).map((file) => ({ ...file, name: redactSlackPrivateValues(file.name) }))
    } else {
      preview.omissions.push(allowed.message)
    }
  }
  preview.omissions = [...new Set(preview.omissions)]
  return preview
}

/** Resolve the actual workspace URL from Slack and fall back to the verified conversation. */
export const slackThreadPermalink = async (input: SlackTaskInput, authorization: SlackTaskAuthorization) => {
  try {
    const result = await withSlackTaskToken(authorization, (token) =>
      slackApiRequest<{ channel: string; permalink: string }>('chat.getPermalink', token, {
        timeoutMs: 2000,
        params: { channel: input.channelId, message_ts: input.rootTs },
      }),
    )
    const url = new URL(result.permalink)
    if (
      result.channel === input.channelId &&
      url.protocol === 'https:' &&
      url.hostname.endsWith('.slack.com') &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === `/archives/${input.channelId}/p${input.rootTs.replace('.', '')}`
    ) {
      return { threadUrl: `${url.origin}${url.pathname}` }
    }
  } catch {
    // A permalink can be unavailable even when the conversation is still accessible.
  }
  return { conversationUrl: `https://slack.com/app_redirect?team=${input.teamId}&channel=${input.channelId}` }
}
