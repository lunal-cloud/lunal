import type { AccessMode } from '@lunal/shared'
import { useEffect, useRef } from 'react'
import { api } from '@/lib/api'

/** What a new task would start with, as useCreateTask sends it. */
export interface TaskPicks {
  environmentId: string
  branch?: string
  size?: string
  os?: string
  sandboxCredentialId?: string
  agentCredentialId?: string
}

/** What the next message in a chat would go with, as useSendMessage sends it. */
export interface MessagePicks {
  chatId: string
  model?: string
  effort?: string
  access?: AccessMode
  agentCredentialId?: string
}

/** Asked this long after a key press, and again this often while the typing goes on. */
const WAIT_MS = 400
const EVERY_MS = 60_000

/**
 * While `text` is typed, asks the server to get what it needs ready. `picks`
 * null: nothing to get ready. Text that was there already (a draft) doesn't
 * count until it's changed; `box` says which box it's in, where that changes.
 */
const usePrepare = (path: string, text: string, picks: object | null, box = '') => {
  const before = useRef<string | null>(text)
  const asked = useRef({ key: '', at: 0 })
  const inBox = useRef(box)
  const key = picks ? JSON.stringify(picks) : ''
  useEffect(() => {
    if (inBox.current !== box) {
      inBox.current = box
      before.current = text
    }
    if (text === before.current) return
    before.current = null
    // Sent, or cleared: what's typed next is another message.
    if (!text.trim()) asked.current.key = ''
    if (!key || !text.trim()) return
    if (asked.current.key === key && Date.now() - asked.current.at < EVERY_MS) return
    const timer = setTimeout(() => {
      asked.current = { key, at: Date.now() }
      // Only makes things quicker: the message goes just the same without.
      void api.post(path, JSON.parse(key)).catch(() => {})
    }, WAIT_MS)
    return () => clearTimeout(timer)
  }, [path, text, key, box])
}

/**
 * While a new task is typed: its sandbox, so it's there (or nearly) once the
 * message is sent. The server lets it go a few minutes after the last time it's asked.
 */
export const usePrepareTask = (text: string, picks: TaskPicks | null) => usePrepare('/tasks/prepare', text, picks)

/** While a message is typed in one of a task's chats: its sandbox is woken, and the chat's agent started. */
export const usePrepareMessage = (taskId: string, chatId: string, text: string, picks: MessagePicks | null) =>
  usePrepare(`/tasks/${taskId}/prepare`, text, picks, chatId)
