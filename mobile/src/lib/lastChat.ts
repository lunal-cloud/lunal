import { storage } from '@/lib/storage'

/** The chat a task was left on, so opening it again shows the same one. */
const key = (taskId: string) => `lunal.chat.${taskId}`

export const lastChat = (taskId: string) => storage.get(key(taskId))
export const rememberChat = (taskId: string, chatId: string) => storage.set(key(taskId), chatId)

/** The thread's page, if it's open: it stays mounted, so it's told which chat to show. */
const listeners = new Map<string, (chatId: string) => void>()
export const onOpenChat = (taskId: string, listener: (chatId: string) => void) => {
  listeners.set(taskId, listener)
  return () => {
    if (listeners.get(taskId) === listener) listeners.delete(taskId)
  }
}
/** Shows this chat in the thread, now if its page is open, else when it opens. */
export const openChat = (taskId: string, chatId: string) => {
  rememberChat(taskId, chatId)
  listeners.get(taskId)?.(chatId)
}

export const forgetChat = (taskId: string) => storage.set(key(taskId), null)
