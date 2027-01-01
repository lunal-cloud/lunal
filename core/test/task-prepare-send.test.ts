import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Sandbox, TaskChat } from '../src/generated/prisma/client.js'

/*
 * Choosing the session and prompt after the sandbox is ready: a replaced
 * sandbox must use its restored session, or fall back to the conversation
 * history when restore left no session.
 */

const db = vi.hoisted(() => ({ session: 'stale-session' as string | null, findChat: 0 }))
const chatHistory = vi.fn()

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    taskChat: {
      findFirst: async () => {
        db.findChat++
        return { id: 'c1', agentSessionId: db.session }
      },
    },
  },
}))
vi.mock('../src/services/agent-run-service.js', () => ({
  chatHistory: (...args: unknown[]) => chatHistory(...args),
}))

const { prepareSend } = await import('../src/services/task-service.ts')
const chat = (session: string | null) => ({ id: 'c1', agentSessionId: session }) as TaskChat
const sandbox = (id: string) => ({ id }) as Sandbox

beforeEach(() => {
  db.session = 'stale-session'
  db.findChat = 0
  chatHistory.mockReset()
  chatHistory.mockResolvedValue('user: hi\nagent: hello')
})

describe('prepareSend', () => {
  test('a quick send uses the chat session already known, without re-reading it', async () => {
    const quick = sandbox('box')
    const result = await prepareSend({
      used: quick,
      quick,
      chat: chat('quick-session'),
      taskId: 't1',
      chatId: 'c1',
      messageId: 'm1',
      promptMessage: { id: 'p1', content: 'hello' },
      missed: [],
    })
    expect(result).toEqual({ sessionId: 'quick-session', asked: 'hello' })
    expect(db.findChat).toBe(0)
    expect(chatHistory).not.toHaveBeenCalled()
  })

  test('a replacement sandbox uses the session restored into it', async () => {
    db.session = 'restored-session'
    const result = await prepareSend({
      used: sandbox('new'),
      quick: sandbox('old'),
      chat: chat('stale-session'),
      taskId: 't1',
      chatId: 'c1',
      messageId: 'm1',
      promptMessage: { id: 'p1', content: 'hello' },
      missed: [],
    })
    expect(result).toEqual({ sessionId: 'restored-session', asked: 'hello' })
    expect(db.findChat).toBe(1)
    expect(chatHistory).not.toHaveBeenCalled()
  })

  test('a replacement sandbox with no session gets the conversation history', async () => {
    db.session = null
    const result = await prepareSend({
      used: sandbox('new'),
      quick: sandbox('old'),
      chat: chat('stale-session'),
      taskId: 't1',
      chatId: 'c1',
      messageId: 'm1',
      promptMessage: { id: 'p1', content: 'hello' },
      missed: [],
    })
    expect(result.sessionId).toBeNull()
    expect(db.findChat).toBe(1)
    expect(chatHistory).toHaveBeenCalledWith('c1', ['m1', 'p1'])
    expect(result.asked).toContain('<conversation>\nuser: hi\nagent: hello\n</conversation>')
    expect(result.asked).toContain('The new message:\n\nhello')
  })
})
