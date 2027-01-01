import { describe, expect, it } from 'vitest'
import { emptyRun } from '@lunal/shared'
import { linkedTaskRequest, taskRequestLink } from '../src/lib/taskRequestLink'

describe('Slack request deep link', () => {
  const first = { kind: 'permission', id: 'first', action: 'tool', summary: 'First tool' } as const
  const second = { kind: 'permission', id: 'second/?', action: 'edit', summary: 'Second tool' } as const
  const run = { ...emptyRun('run-1', 0), waiting: [first, second] }
  const link = taskRequestLink('?chat=chat-2&run=run-1&request=second%2F%3F')!

  it('selects the exact request even when it is not at the head of the queue', () => {
    expect(linkedTaskRequest(link, 'chat-2', run)).toEqual(second)
  })

  it('never falls back to another run, chat, or still-pending request', () => {
    expect(linkedTaskRequest(link, 'chat-1', run)).toBeUndefined()
    expect(linkedTaskRequest(link, 'chat-2', { ...run, id: 'run-2' })).toBeUndefined()
    expect(linkedTaskRequest(link, 'chat-2', { ...run, waiting: [first] })).toBeUndefined()
    expect(linkedTaskRequest(link, 'chat-2', { ...run, status: 'done' })).toBeUndefined()
    expect(taskRequestLink('?chat=chat-2&request=second')).toBeNull()
  })
})
