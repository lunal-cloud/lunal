import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { foldRun, type AgentEvent, type RunState } from '@lunal/shared'
import { getAuthToken } from './authToken'

/*
 * A chat's run as it happens. Core streams it as server-sent events: the run
 * so far, then each agent event. It's opened as soon as the reply exists,
 * while the sandbox and agent are still readied: core holds it until the run
 * starts, so nothing waits on the task's polling, which stops in a hidden tab.
 *
 * Events can come by the hundred a second while the agent writes, so they
 * queue up and are folded in once per frame: React hears about one change per
 * frame, not one per token.
 *
 * A hidden tab does no folding at all (Chrome holds its timers back): events
 * wait, and the moment the tab is seen again they're folded in one go. If the
 * connection went quiet meanwhile (a frozen or sleeping tab), it's replaced at
 * once, and core starts the new one with the whole run so far.
 *
 * Leaving the chat (another chat, task or page) doesn't drop it: the stream
 * stays connected a few minutes (LINGER_MS) and holds what comes, so coming
 * back shows the reply as it is now, with no reconnect and no loader. A run that
 * ends meanwhile still tells onEnd, which writes the finished reply into the
 * cache, so it shows complete on return.
 */

export interface LiveRun {
  /** The reply message the run fills in. */
  messageId: string
  run: RunState
}

const BASE = import.meta.env.VITE_API_URL || '/api'
const RETRY_MS = [500, 1000, 2000, 4000, 8000]
/** Core sends a heartbeat every 15 s: silent longer than this, the connection is gone. */
const SILENT_MS = 20_000
/** How long a stream nobody shows stays connected, for coming back to it. */
const LINGER_MS = 5 * 60_000
/** Events that wait while nobody's looking are folded in once this many are held. */
const MAX_WAITING = 500

class ChatStream {
  private value: LiveRun | null = null
  private listeners = new Set<() => void>()
  private queue: AgentEvent[] = []
  /** The pending fold: a frame, or a timer in a hidden tab. */
  private pending: (() => void) | null = null
  private abort: AbortController | null = null
  private users = 0
  private retries = 0
  private ended = false
  /** When anything last came down the connection (heartbeats too). */
  private heardAt = 0
  /** The wait before the next reconnect, to skip when the tab is seen again. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /** Closes the stream once nobody has shown it for LINGER_MS. */
  private lingerTimer: ReturnType<typeof setTimeout> | null = null
  /** Connected or connecting (until close). */
  private openNow = false
  /** Told when the run ends, with how it ended (null if it had already ended before this connected). */
  private onEnd: ((finished: LiveRun | null) => void) | null = null

  private readonly url: string

  readonly messageId: string

  constructor(url: string, messageId: string) {
    this.url = url
    this.messageId = messageId
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = () => this.value?.run ?? null

  /** Someone wants the stream: opens it if it isn't. */
  open(onEnd: (finished: LiveRun | null) => void) {
    this.onEnd = onEnd
    const previous = streams.get(this.url)
    if (previous && previous !== this && !previous.users) previous.close()
    streams.set(this.url, this)
    this.users++
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    // Still connected from before (lingering): it's current already. Else (closed, or that run ended) a new connection.
    if (!this.openNow || this.ended) {
      this.close()
      this.openNow = true
      this.ended = false
      this.retries = 0
      document.addEventListener('visibilitychange', this.onVisible)
      void this.connect()
    } else {
      // What came while nobody showed it.
      this.pending?.()
      this.flush()
      if (this.retryTimer) {
        // Dropped meanwhile, waiting to reconnect: now.
        clearTimeout(this.retryTimer)
        this.retryTimer = null
        this.retries = 0
        void this.connect()
      }
    }
    return () => {
      this.users--
      if (this.users > 0) return
      if (this.ended || streams.get(this.url) !== this) return this.close()
      // Kept a while, for coming back.
      this.lingerTimer = setTimeout(() => this.close(), LINGER_MS)
    }
  }

  private close() {
    if (!this.users && streams.get(this.url) === this) streams.delete(this.url)
    this.openNow = false
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    document.removeEventListener('visibilitychange', this.onVisible)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.abort?.abort()
    this.abort = null
    this.pending?.()
    this.pending = null
    this.queue = []
    this.set(null)
  }

  private set(value: LiveRun | null) {
    this.value = value
    for (const listener of this.listeners) listener()
  }

  private flush = () => {
    this.pending = null
    if (!this.value || !this.queue.length) return (this.queue = [])
    let run = this.value.run
    for (const event of this.queue) run = foldRun(run, event)
    this.queue = []
    this.set({ ...this.value, run })
  }

  /** Back on the tab: show everything that came meanwhile, and get a live connection now. */
  private onVisible = () => {
    if (document.hidden || !this.openNow) return
    this.pending?.()
    this.flush()
    if (this.ended) return
    const waiting = this.retryTimer !== null
    const silent = Date.now() - this.heardAt > SILENT_MS
    if (!waiting && !silent) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retries = 0
    this.abort?.abort()
    void this.connect()
  }

  private async connect() {
    const abort = new AbortController()
    this.abort = abort
    this.heardAt = Date.now()
    try {
      const token = await getAuthToken()
      const response = await fetch(`${BASE}${this.url}`, {
        signal: abort.signal,
        headers: { accept: 'text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
      if (!response.ok || !response.body) throw new Error(`stream ${response.status}`)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (abort.signal.aborted) return
        if (done) break
        this.heardAt = Date.now()
        buffer += decoder.decode(value, { stream: true })
        let end: number
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          this.handle(buffer.slice(0, end))
          buffer = buffer.slice(end + 2)
        }
      }
    } catch {
      // Dropped or refused: retried below.
    }
    if (abort.signal.aborted || this.ended || !this.openNow) return
    // Dropped mid-run: reconnect; the server starts over with the run so far.
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null
        if (!abort.signal.aborted && this.openNow && !this.ended) void this.connect()
      },
      RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)],
    )
  }

  private handle(frame: string) {
    let event = 'message'
    let data = ''
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (event === 'run') {
      this.retries = 0
      this.queue = []
      const live = JSON.parse(data) as LiveRun
      // The server streams by chat. A reconnect can race the next reply.
      this.set(live.messageId === this.messageId ? live : null)
    } else if (event === 'event') {
      const agentEvent = JSON.parse(data) as AgentEvent
      this.queue.push(agentEvent)
      // Hidden, or nobody showing it: nothing to draw, so they wait (open, onVisible or the end folds them).
      if (this.pending) return
      if (document.hidden || this.users === 0) {
        if (this.queue.length >= MAX_WAITING) this.flush()
        return
      }
      const frame = requestAnimationFrame(this.flush)
      this.pending = () => cancelAnimationFrame(frame)
    } else if (event === 'end') {
      this.ended = true
      this.pending?.()
      this.flush()
      this.onEnd?.(this.value)
      // Nobody's showing it: done with it (its reply is in the cache now).
      if (this.users === 0) this.close()
    }
  }
}

const streams = new Map<string, ChatStream>()

/** Reuse a lingering connection only while it still belongs to this reply. */
export const streamFor = (taskId: string, chatId: string, messageId: string) => {
  const url = `/tasks/${taskId}/chats/${chatId}/live`
  const stream = streams.get(url)
  return stream?.messageId === messageId ? stream : new ChatStream(url, messageId)
}

export type LiveStream = Pick<ChatStream, 'get' | 'subscribe'> | null

/** The page owns the connection, but only the components displaying it subscribe. */
export const useOpenLiveRun = (
  taskId: string,
  chatId: string | undefined,
  messageId: string | undefined,
  onEnd: (finished: LiveRun | null) => void,
): LiveStream => {
  const stream = useMemo(() => (chatId && messageId ? streamFor(taskId, chatId, messageId) : null), [taskId, chatId, messageId])
  useEffect(() => {
    if (!stream) return
    return stream.open(onEnd)
  }, [stream, onEnd])
  return stream
}

const NONE = () => () => {}

/** Return a stable value from pick so unrelated events don't redraw the caller. */
export const useLivePart = <T>(stream: LiveStream, pick: (run: RunState | null) => T): T =>
  useSyncExternalStore(stream?.subscribe ?? NONE, () => pick(stream?.get() ?? null))
