import { API } from '../config.js'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}
/** What to say about a failure. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

let token = ''
export const setToken = (next: string) => (token = next)
export const getToken = () => token

const headers = () => ({ ...(token && { authorization: `Bearer ${token}` }) })

const failure = async (response: Response) => {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string; issues?: { message?: string }[] }
  } | null
  const { code = 'unknown', message, issues } = body?.error ?? {}
  if (response.status === 429) return new ApiError(429, 'busy', 'Too many requests just now. Wait a minute and try again.')
  return new ApiError(response.status, code, issues?.[0]?.message || message || `The server answered ${response.status}.`)
}

type Query = Record<string, string | number | boolean | undefined>

const request = async (
  method: string,
  path: string,
  { body, query, timeout = 20_000 }: { body?: unknown; query?: Query; timeout?: number } = {},
) => {
  const url = new URL(`${API}/api${path}`)
  for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value))
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: { ...headers(), ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError')
      throw new ApiError(0, 'timeout', 'Lunal took too long to answer. Try again.')
    throw new ApiError(0, 'offline', `Couldn’t reach Lunal (${new URL(API).host}). Check your connection.`)
  }
  if (!response.ok) throw await failure(response)
  return response.status === 204 ? null : ((await response.json()) as { data: unknown; steered?: boolean })
}

/** Long enough for a provider or an agent's first start. */
export const SLOW = 120_000

export const api = {
  get: async <T>(path: string, query?: Query, timeout?: number) => (await request('GET', path, { query, timeout }))?.data as T,
  post: async <T>(path: string, body?: unknown, timeout?: number) =>
    (await request('POST', path, { body: body ?? {}, timeout }))?.data as T,
  /** With what the server says beside the data. */
  postFull: async <T>(path: string, body: unknown, timeout?: number) => (await request('POST', path, { body, timeout })) as T,
  put: async <T>(path: string, body: unknown, timeout?: number) => (await request('PUT', path, { body, timeout }))?.data as T,
  patch: async <T>(path: string, body: unknown, timeout?: number) => (await request('PATCH', path, { body, timeout }))?.data as T,
  delete: async <T>(path: string, query?: Query, timeout?: number) => (await request('DELETE', path, { query, timeout }))?.data as T,
}

/** Core sends a heartbeat every 15 s: silent longer than this, the connection is gone. */
const SILENT_MS = 25_000
const RETRY_MS = [300, 1000, 2000, 4000, 8000]

/**
 * Server-sent events, reconnecting when they drop, until stopped. `onEvent`
 * returns true when it's had the last one.
 */
export const listen = (path: string, onEvent: (event: string, data: string) => boolean | void) => {
  let stopped = false
  let abort = new AbortController()
  const run = async () => {
    for (let failures = 0; !stopped; failures++) {
      abort = new AbortController()
      let silence: ReturnType<typeof setTimeout> | undefined
      const heard = () => {
        clearTimeout(silence)
        silence = setTimeout(() => abort.abort(), SILENT_MS)
      }
      try {
        heard()
        const response = await fetch(`${API}/api${path}`, { headers: { accept: 'text/event-stream', ...headers() }, signal: abort.signal })
        // Gone, or signed out: asking again won't change it.
        if (response.status === 401 || response.status === 403 || response.status === 404) return
        if (!response.ok || !response.body) throw new Error(`stream ${response.status}`)
        const decoder = new TextDecoder()
        let buffer = ''
        for await (const chunk of response.body) {
          heard()
          failures = 0
          buffer += decoder.decode(chunk as Uint8Array, { stream: true })
          let end: number
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            let event = 'message'
            let data = ''
            for (const line of buffer.slice(0, end).split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim()
              else if (line.startsWith('data:')) data += line.slice(5).trim()
            }
            buffer = buffer.slice(end + 2)
            if (!stopped && data && onEvent(event, data)) return
          }
        }
      } catch {
        // Dropped: again below.
      } finally {
        clearTimeout(silence)
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]))
    }
  }
  void run()
  return () => {
    stopped = true
    abort.abort()
  }
}
