import { afterEach, expect, test, vi } from 'vitest'
import { listenForAlerts } from '../src/lib/agentAlerts.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('reads alerts split across chunks, and reconnects when dropped', async () => {
  vi.useFakeTimers()
  const feeds: ReadableStreamDefaultController<Uint8Array>[] = []
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ start: (feed) => void feeds.push(feed) })))
  const send = (at: number, text: string) => feeds[at]!.enqueue(new TextEncoder().encode(text))
  const heard: string[] = []
  const stop = new AbortController()
  const listening = listenForAlerts((alert) => heard.push(alert.kind), stop.signal)

  await vi.waitFor(() => expect(feeds).toHaveLength(1))
  send(0, ': \n\nevent: alert\ndata: {"kind":"in')
  send(0, 'put","taskId":"t","chatId":"c"}\n\n')
  await vi.waitFor(() => expect(heard).toEqual(['input']))

  feeds[0]!.close()
  // It waits a second first.
  await vi.waitFor(() => expect(feeds).toHaveLength(2), { timeout: 5000 })
  send(1, 'event: alert\ndata: {"kind":"done","taskId":"t","chatId":"c"}\n\n')
  await vi.waitFor(() => expect(heard).toEqual(['input', 'done']))

  stop.abort()
  feeds[1]!.close()
  await listening
})
