import { getAuthToken } from './authToken'

/** What core says over /tasks/alerts: an agent in one of the user's threads is done, or needs them. */
export interface AgentAlert {
  kind: 'done' | 'input'
  taskId: string
  chatId: string
}

const BASE = import.meta.env.VITE_API_URL || '/api'
const RETRY_MS = [1000, 2000, 5000, 15_000, 60_000]
/** Core sends a heartbeat every 15 s: silent longer than this (the computer slept), the connection is gone. */
const SILENT_MS = 45_000

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })

/** Listens until `signal` aborts, reconnecting when dropped. */
export const listenForAlerts = async (onAlert: (alert: AgentAlert) => void, signal: AbortSignal) => {
  let retries = 0
  while (!signal.aborted) {
    const connection = new AbortController()
    const close = () => connection.abort()
    signal.addEventListener('abort', close)
    let silence = setTimeout(close, SILENT_MS)
    try {
      const token = await getAuthToken()
      const response = await fetch(`${BASE}/tasks/alerts`, {
        signal: connection.signal,
        headers: { accept: 'text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
      if (!response.ok || !response.body) throw new Error(`alerts ${response.status}`)
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done || signal.aborted) break
        retries = 0
        clearTimeout(silence)
        silence = setTimeout(close, SILENT_MS)
        const frames = (buffer + value).split('\n\n')
        buffer = frames.pop()!
        for (const frame of frames) {
          const data = /^event: alert\ndata: (.*)$/.exec(frame)?.[1]
          if (data) onAlert(JSON.parse(data) as AgentAlert)
        }
      }
    } catch {
      // Dropped or refused: tried again below.
    }
    clearTimeout(silence)
    signal.removeEventListener('abort', close)
    if (!signal.aborted) await wait(RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)]!, signal)
  }
}
