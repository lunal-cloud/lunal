import { slackApiRequest, slackConversationsInfo, SlackError } from '../lib/slack-client.js'
import { type SlackTaskInput } from '../lib/slack-task-input.js'
import { authorizeSlackImport, type SlackTaskAuthorization } from './slack-task-context.js'
import { withSlackTaskToken } from './slack-task-routing.js'

const CARD_EVENT = 'lunal_thread_card'
export const slackCardMetadata = (id: string) => ({ event_type: CARD_EVENT, event_payload: { id } })

/** Recover an uncertain post only if Slack returns the bot's marker in the authorized thread. */
export const reconcileSlackCard = async (input: SlackTaskInput, auth: SlackTaskAuthorization, id: string) => {
  if (!auth.installation.botUserId) return null
  try {
    let visibility: boolean | undefined
    if (!input.isDm) {
      const channel = await withSlackTaskToken(auth, (token) => slackConversationsInfo(token, input.channelId))
      if (!channel.historyVisibility) return null
      visibility = channel.historyVisibility === 'private'
    }
    const allowed = await authorizeSlackImport(input, auth.versions, 'context', visibility)
    if (!allowed.allowed || allowed.lunalUserId !== auth.lunalUserId) return null
    const replies = await withSlackTaskToken(auth, (token) =>
      slackApiRequest<{
        messages?: Array<{ user?: string; ts?: string; metadata?: { event_type?: string; event_payload?: { id?: string } } }>
      }>('conversations.replies', token, {
        timeoutMs: 3000,
        params: { channel: input.channelId, ts: input.rootTs, limit: '15', include_all_metadata: 'true' },
      }),
    )
    const message = replies.messages?.find(
      ({ metadata, ts, user }) =>
        user === auth.installation.botUserId &&
        typeof ts === 'string' &&
        /^\d+\.\d+$/.test(ts) &&
        metadata?.event_type === CARD_EVENT &&
        metadata.event_payload?.id === id,
    )
    return message?.ts ?? null
  } catch (error) {
    if (error instanceof SlackError && error.status === 429) throw error
    return null
  }
}
