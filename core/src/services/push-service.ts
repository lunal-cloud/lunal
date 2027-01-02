import type { RunState } from '@lunal/shared'
import { getAgent } from '../agents/registry.js'
import { prisma } from '../lib/prisma.js'

/*
 * Notifications on the phone when an agent finishes, through Expo's push
 * service (it passes them on to Apple and Google). The app doesn't show them
 * while it's open.
 */

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
/** The most phones one account is told on: the latest ones used. */
const MAX_DEVICES = 20

/** This phone is this account's now: whoever used it before isn't told on it anymore. */
export const registerPushDevice = (userId: string, token: string) =>
  prisma.pushDevice.upsert({ where: { token }, create: { token, userId }, update: { userId } })

interface EndedMessage {
  taskId: string
  chatId: string
  status: 'RUNNING' | 'DONE' | 'FAILED'
  run: unknown
}

/** Whether the agent ended by itself, done or failed: not when its user stopped it. */
export const endedByItself = ({ status, run }: Pick<EndedMessage, 'status' | 'run'>) =>
  // Stopped: the run says so, or there's none yet (stopped while its sandbox was set up).
  status === 'FAILED' || (run as RunState | null)?.status === 'done'

/** Tells the task's owner that the agent finished, or couldn't. Not when they stopped it themselves. */
export const notifyRunEnded = async ({ taskId, chatId, status, run }: EndedMessage) => {
  if (!endedByItself({ status, run })) return
  const chat = await prisma.taskChat.findUnique({
    where: { id: chatId },
    select: {
      number: true,
      title: true,
      agentCredentialId: true,
      task: {
        select: {
          title: true,
          agentCredentialId: true,
          user: { select: { pushDevices: { select: { token: true }, orderBy: { updatedAt: 'desc' }, take: MAX_DEVICES } } },
        },
      },
    },
  })
  const devices = chat?.task.user.pushDevices
  if (!chat || !devices?.length) return

  const key = await prisma.providerCredential.findUnique({
    where: { id: chat.agentCredentialId ?? chat.task.agentCredentialId },
    select: { provider: true },
  })
  const agent = (key && getAgent(key.provider)?.info.name) ?? 'Your agent'
  // A later tab is named too: the thread's title alone wouldn't say which one.
  const thread = chat.number > 0 && chat.title ? `${chat.task.title} · ${chat.title}` : chat.task.title
  const message = {
    title: status === 'FAILED' ? `${agent} couldn’t finish` : `${agent} finished`,
    body: thread.slice(0, 300),
    sound: 'default',
    priority: 'high',
    channelId: 'default',
    ttl: 24 * 60 * 60,
    // One per chat: a newer one takes the older one's place.
    collapseId: chatId,
    tag: chatId,
    data: { taskId, chatId },
  }
  const res = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(devices.map(({ token }) => ({ to: token, ...message }))),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Expo's push service answered ${res.status}`)
  const { data: tickets = [] } = (await res.json()) as { data?: { status: string; message?: string; details?: { error?: string } }[] }
  // In the order sent. A phone that deleted the app, or signed out, is forgotten.
  const gone = devices.filter((_, i) => tickets[i]?.details?.error === 'DeviceNotRegistered').map(({ token }) => token)
  if (gone.length) await prisma.pushDevice.deleteMany({ where: { token: { in: gone } } })
  const refused = tickets.find((ticket) => ticket.status === 'error' && ticket.details?.error !== 'DeviceNotRegistered')
  if (refused) console.warn('[push]', refused.details?.error ?? 'refused', refused.message)
}
