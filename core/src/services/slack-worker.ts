import { parseSlackTaskInteraction, slackTaskInput } from '../lib/slack-task-input.js'
import { submitSlackClarification } from './slack-clarifications.js'
import { startSlackDeliveryWorker } from './slack-delivery.js'
import { dispatchSlackTaskEvent, dispatchSlackTaskInteraction } from './slack-task-service.js'
import { refreshSlackPullRequests } from './slack-pull-requests.js'
import { deliverSlackThreadCard } from './slack-thread-card.js'

export const startSlackWorker = () =>
  startSlackDeliveryWorker(async (kind, body) => {
    if (kind === 'event') {
      await dispatchSlackTaskEvent(slackTaskInput.parse(body))
    } else if (kind === 'interaction') {
      const interaction = parseSlackTaskInteraction(body)
      if (!interaction) return
      if (interaction.type === 'view_submission' && interaction.view.callback_id === 'lunal_answer_question') {
        await submitSlackClarification(interaction.view, {
          teamId: interaction.team.id,
          userId: interaction.user.id,
          appId: interaction.api_app_id,
        })
      } else {
        await dispatchSlackTaskInteraction(interaction)
      }
    } else if (kind === 'card') {
      const { taskId, force } = body as { taskId: string; force?: boolean }
      await deliverSlackThreadCard(taskId, { force })
    } else if (kind === 'pull_requests') {
      await refreshSlackPullRequests((body as { taskId: string }).taskId)
    }
  })
