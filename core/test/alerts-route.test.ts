import type { AddressInfo } from 'node:net'
import express from 'express'
import { expect, test, vi } from 'vitest'

vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    req.user = { id: 'u1' }
    next()
  },
}))

const { tasksRouter } = await import('../src/routes/tasks.ts')
const { alertUser } = await import('../src/services/user-alerts.ts')

test('streams the signed-in user their alerts', async () => {
  const server = express().use('/tasks', tasksRouter).listen(0)
  const abort = new AbortController()
  try {
    const { port } = server.address() as AddressInfo
    const response = await fetch(`http://127.0.0.1:${port}/tasks/alerts`, { signal: abort.signal })
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    expect((await reader.read()).value).toBe(': \n\n')
    alertUser('someone-else', { kind: 'done', taskId: 't0', chatId: 'c0' })
    alertUser('u1', { kind: 'input', taskId: 't1', chatId: 'c1' })
    expect((await reader.read()).value).toBe('event: alert\ndata: {"kind":"input","taskId":"t1","chatId":"c1"}\n\n')
  } finally {
    abort.abort()
    server.close()
  }
})
