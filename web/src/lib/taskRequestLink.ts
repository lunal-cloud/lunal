import type { RunState } from '@lunal/shared'

export const taskRequestLink = (search: string) => {
  const params = new URLSearchParams(search)
  const chatId = params.get('chat')
  const runId = params.get('run')
  const requestId = params.get('request')
  if (!chatId || chatId.length > 64 || !runId || runId.length > 100 || !requestId || requestId.length > 500) return null
  return { chatId, runId, requestId }
}

export type TaskRequestLink = NonNullable<ReturnType<typeof taskRequestLink>>

export const linkedTaskRequest = (link: TaskRequestLink, chatId: string | undefined, run: RunState | null) =>
  chatId === link.chatId && run?.id === link.runId && run.status === 'running'
    ? run.waiting.find(({ id }) => id === link.requestId)
    : undefined
