import { emptyRun, foldRun, type RunState } from '@lunal/shared'
import { beforeEach, expect, test, vi } from 'vitest'
import { recoverInterruptedRuns, sendMessage, stopChat } from '../src/services/task-service.js'

const { prisma, resumeAgentRun, stopAgentRun, closeAwaiting, dropHeldSteers } = vi.hoisted(() => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    task: { findFirst: vi.fn(), updateMany: vi.fn() },
    taskChat: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    taskMessage: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  },
  resumeAgentRun: vi.fn(),
  stopAgentRun: vi.fn(),
  closeAwaiting: vi.fn(),
  dropHeldSteers: vi.fn(),
}))

vi.mock('../src/lib/prisma.js', () => ({ prisma }))
vi.mock('../src/services/billing-service.js', () => ({ requireLicense: vi.fn() }))
vi.mock('../src/services/agent-run-service.js', () => ({
  resumeAgentRun,
  stopAgentRun,
  closeAwaiting,
  dropHeldSteers,
  liveRunForChat: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  prisma.task.findFirst.mockResolvedValue({ id: 'task', userId: 'user', status: 'IDLE' })
  prisma.taskChat.findFirst.mockResolvedValue({ id: 'chat', taskId: 'task', status: 'IDLE' })
})

test('a failed reply insert rolls back the claim, task status, prompt and attachment', async () => {
  let committed = { chat: 'IDLE', task: 'IDLE', messages: [] as { role: string; content?: string; attachments?: unknown }[] }
  const insertError = new Error('reply insert failed')
  const insertReply = vi.fn()
  prisma.$transaction.mockImplementation(async (callback) => {
    const pending = structuredClone(committed)
    const result = await callback({
      taskChat: {
        updateMany: async ({ data }: { data: { status: string } }) => {
          pending.chat = data.status
          return { count: 1 }
        },
        findUnique: async () => ({ agentSessionId: null }),
      },
      task: {
        update: async ({ data }: { data: { status: string } }) => {
          pending.task = data.status
        },
      },
      taskMessage: {
        create: async ({ data }: { data: (typeof pending.messages)[number] }) => {
          if (data.role === 'AGENT') {
            insertReply({
              chat: pending.chat,
              task: pending.task,
              messages: pending.messages,
            })
            throw insertError
          }
          pending.messages.push(data)
          return { id: 'prompt' }
        },
      },
    })
    committed = pending
    return result
  })

  await expect(
    sendMessage('user', 'task', {
      prompt: 'Open the file',
      attachments: [{ name: 'note.txt', mime: 'text/plain', base64: 'eA==' }],
    }),
  ).rejects.toBe(insertError)

  expect(insertReply).toHaveBeenCalledExactlyOnceWith({
    chat: 'RUNNING',
    task: 'RUNNING',
    messages: [
      expect.objectContaining({
        role: 'USER',
        content: 'Open the file',
        attachments: { create: [{ name: 'note.txt', mime: 'text/plain', size: 1, data: Buffer.from('x') }] },
      }),
    ],
  })
  expect(committed).toEqual({ chat: 'IDLE', task: 'IDLE', messages: [] })
  expect(prisma.taskMessage.create).not.toHaveBeenCalled()
})

test('a delayed stop does not finalize a newer reply', async () => {
  const createdAt = new Date()
  const replies = new Map([
    ['old', { id: 'old', status: 'RUNNING', createdAt }],
    ['new', { id: 'new', status: 'RUNNING', createdAt }],
  ])
  let liveReply = 'old'
  prisma.taskChat.findFirst.mockResolvedValue({ id: 'chat', status: 'RUNNING' })
  prisma.taskMessage.findFirst.mockImplementation(async () => replies.get(liveReply))
  prisma.taskMessage.findUnique.mockImplementation(async ({ where }) => {
    const reply = replies.get(where.id)
    return !where.status || reply?.status === where.status ? reply : null
  })
  stopAgentRun.mockImplementation(async (_chatId, messageId) => {
    replies.get('old')!.status = 'DONE'
    liveReply = 'new'
    return !messageId || messageId === liveReply
  })

  await stopChat('user', 'task', 'chat')

  expect(stopAgentRun).toHaveBeenCalledExactlyOnceWith('chat', 'old')
  expect(replies.get('new')?.status).toBe('RUNNING')
  expect(prisma.$transaction).not.toHaveBeenCalled()
  expect(closeAwaiting).not.toHaveBeenCalled()
})

test('a stop with no running reply does not target the next run', async () => {
  prisma.taskChat.findFirst.mockResolvedValue({ id: 'chat', status: 'RUNNING' })
  prisma.taskMessage.findFirst.mockResolvedValue(null)

  await stopChat('user', 'task', 'chat')

  expect(stopAgentRun).not.toHaveBeenCalled()
  expect(prisma.$transaction).not.toHaveBeenCalled()
})

test('a late failure from a recovered reply leaves the newer run active', async () => {
  const state: RunState = {
    ...foldRun(emptyRun('old', 1), {
      type: 'step.open',
      runId: 'old',
      at: 2,
      stepId: 'reply',
      body: { kind: 'reply', text: 'already saved' },
    }),
    seq: 12,
  }
  prisma.taskMessage.findMany.mockResolvedValue([
    { id: 'old', taskId: 'task', chatId: 'chat', createdAt: new Date(), run: state, task: { userId: 'user', sandboxId: 'sandbox' } },
  ])
  resumeAgentRun.mockResolvedValue(undefined)
  await recoverInterruptedRuns()

  expect(resumeAgentRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ messageId: 'old', state }))
  const replies = new Map([
    ['old', 'DONE'],
    ['new', 'RUNNING'],
  ])
  const updateChat = vi.fn()
  prisma.$transaction.mockImplementation(async (callback) =>
    callback({
      taskMessage: {
        updateMany: async ({ where, data }: { where: { id: string; status: string }; data: { status: string } }) => {
          if (replies.get(where.id) !== where.status) return { count: 0 }
          replies.set(where.id, data.status)
          return { count: 1 }
        },
      },
      taskChat: { updateMany: updateChat },
    }),
  )
  const [{ onEnd }] = resumeAgentRun.mock.calls[0]!

  await onEnd({ status: 'FAILED', error: 'stale failure', content: '' })

  expect(replies.get('old')).toBe('DONE')
  expect(replies.get('new')).toBe('RUNNING')
  expect(updateChat).not.toHaveBeenCalled()
  expect(closeAwaiting).not.toHaveBeenCalled()
  expect(prisma.$executeRaw).not.toHaveBeenCalled()
})
