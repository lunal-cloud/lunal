import { foldRun, type AgentEvent, type RunState } from '@lunal/shared'
import { api, ApiError, listen, messageOf } from './api/client.js'
import type {
  AgentInfo,
  Billing,
  Credential,
  Environment,
  Github,
  GithubRepo,
  GitRepo,
  Listing,
  Me,
  ProviderInfo,
  Sandbox,
  Settings,
  Sizes,
  Task,
  TaskSummary,
} from './api/types.js'
import { readCache, writeCache } from './config.js'

/*
 * Everything the screens show, read once and shared. A screen asks for what it
 * needs while it's drawn (`get`): it gets what's here at once, and if that's
 * old or missing it's fetched and the screen drawn again.
 */

let changed = () => {}
/** Who to tell that something on screen may have changed. */
export const onChange = (draw: () => void) => (changed = draw)
let signedOut = () => {}
export const onSignedOut = (then: () => void) => (signedOut = then)

/** After a failure, asking again waits this long (unless someone asks for it). */
const RETRY_MS = 8000
/** While a sandbox that was put away comes back. */
const WAKING_MS = 3000

export class Query<T> {
  data: T | undefined
  error: string | null = null
  /** The sandbox is on its way back: it's asked again till then. */
  waking = false
  private at = 0
  private failedAt = 0
  private version = 0
  private running: Promise<T | undefined> | null = null

  constructor(
    private readonly fetcher: () => Promise<T>,
    private readonly options: { stale: number; cache?: string },
  ) {
    if (options.cache) this.data = readCache<T>(options.cache)
  }

  get loading() {
    return this.running !== null
  }

  /** What's known now; fetches it when it's missing or old. */
  get(): T | undefined {
    const now = Date.now()
    if (!this.running && now - this.at > this.options.stale && now - this.failedAt > (this.waking ? WAKING_MS : RETRY_MS))
      void this.refresh()
    return this.data
  }

  /** Older than this, it's fetched again. */
  keepWithin(ms: number) {
    if (!this.running && Date.now() - Math.max(this.at, this.failedAt) > ms) void this.refresh()
  }

  refresh(): Promise<T | undefined> {
    if (this.running) return this.running
    const version = this.version
    this.running = this.fetcher()
      .then(
        (data) => {
          this.error = null
          this.waking = false
          this.at = Date.now()
          // Changed here meanwhile: this answer is from before that.
          if (version === this.version) this.store(data)
          return this.data
        },
        (error: unknown) => {
          if (error instanceof ApiError && error.status === 401) signedOut()
          this.waking = error instanceof ApiError && error.code === 'sandbox_waking'
          this.error = this.waking ? null : messageOf(error)
          this.failedAt = Date.now()
          return undefined
        },
      )
      .finally(() => {
        this.running = null
        changed()
      })
    return this.running
  }

  /** Fetches again even if it's being fetched now: that answer may be from before. */
  async again() {
    await this.running
    return this.refresh()
  }

  private store(data: T) {
    this.data = data
    if (this.options.cache) writeCache(this.options.cache, data)
  }

  /** Shows a change before the server has answered, or what it answered. */
  set(data: T) {
    this.version++
    this.at = Date.now()
    this.error = null
    this.store(data)
    changed()
  }

  change(edit: (data: T) => T) {
    if (this.data !== undefined) this.set(edit(this.data))
  }
}

/** One query per name (a task, a repo, a folder), made when it's first asked for. */
const family = <T>(fetcher: (name: string) => Promise<T>, stale: number) => {
  const all = new Map<string, Query<T>>()
  return Object.assign(
    (name: string) => {
      let query = all.get(name)
      if (!query) all.set(name, (query = new Query(() => fetcher(name), { stale })))
      return query
    },
    { forget: (starts: string) => [...all.keys()].filter((name) => name.startsWith(starts)).forEach((name) => all.delete(name)) },
  )
}

const MINUTE = 60_000
/** "id path" → its two parts, for queries about something in a task. */
const inTask = (name: string) => {
  const space = name.indexOf(' ')
  return [name.slice(0, space), name.slice(space + 1)] as const
}

export const data = {
  me: new Query<Me>(() => api.get('/auth/me'), { stale: 5 * MINUTE, cache: 'me' }),
  settings: new Query<Settings>(() => api.get('/settings'), { stale: 2 * MINUTE, cache: 'settings' }),
  tasks: new Query<TaskSummary[]>(() => api.get('/tasks'), { stale: MINUTE, cache: 'tasks' }),
  archived: new Query<TaskSummary[]>(() => api.get('/tasks', { archived: true }), { stale: MINUTE }),
  credentials: new Query<Credential[]>(() => api.get('/credentials'), { stale: MINUTE, cache: 'credentials' }),
  providers: new Query<ProviderInfo[]>(() => api.get('/providers'), { stale: 60 * MINUTE, cache: 'providers' }),
  agents: new Query<AgentInfo[]>(() => api.get('/agents'), { stale: 60 * MINUTE, cache: 'agents' }),
  environments: new Query<Environment[]>(() => api.get('/environments'), { stale: MINUTE, cache: 'environments' }),
  github: new Query<Github>(() => api.get('/github'), { stale: 5 * MINUTE }),
  repos: new Query<GithubRepo[]>(() => api.get('/github/repos', {}, 60_000), { stale: 2 * MINUTE }),
  sandboxes: new Query<Sandbox[]>(() => api.get('/sandboxes', { active: true }), { stale: 20_000 }),
  billing: new Query<Billing>(() => api.get('/billing'), { stale: 5 * MINUTE }),
  task: family<Task>((id) => api.get(`/tasks/${id}`), 30_000),
  sizes: family<Sizes>((id) => api.get(`/credentials/${id}/sizes`), 10 * MINUTE),
  branches: family<{ defaultBranch: string; branches: string[] }>((repo) => api.get('/github/branches', { repo }), MINUTE),
  folder: family<Listing>((name) => {
    const [id, path] = inTask(name)
    return api.get(`/tasks/${id}/files`, { path }, 60_000)
  }, 15_000),
  fileIndex: family<{ paths: string[]; truncated: boolean }>((id) => api.get(`/tasks/${id}/files/index`, {}, 60_000), 30_000),
  git: family<{ repos: GitRepo[] }>((id) => api.get(`/tasks/${id}/git`, {}, 60_000), 15_000),
}

/** A task's files or repos changed: what's shown of them is read again. */
export const filesChanged = (taskId: string) => {
  data.folder.forget(`${taskId} `)
  data.fileIndex.forget(taskId)
  data.git.forget(taskId)
  changed()
}

/** A change shown at once and undone if the server refuses. */
export const optimistic = async <T>(query: Query<T>, edit: (data: T) => T, send: () => Promise<unknown>) => {
  const before = query.data
  query.change(edit)
  try {
    return await send()
  } catch (error) {
    if (before !== undefined) query.set(before)
    throw error
  }
}

/*
 * The run of the reply being written, as it happens. Events come by the
 * hundred a second; they're folded in once per drawing, not one by one.
 */
export class LiveChat {
  run: RunState | null = null
  private queue: AgentEvent[] = []
  private readonly stop: () => void

  constructor(
    taskId: string,
    chatId: string,
    readonly messageId: string,
    onEnd: (run: RunState | null) => void,
  ) {
    this.stop = listen(`/tasks/${taskId}/chats/${chatId}/live`, (event, text) => {
      if (event === 'run') {
        const live = JSON.parse(text) as { messageId: string; run: RunState }
        this.queue = []
        // A reconnect can meet the next reply's run.
        this.run = live.messageId === messageId ? live.run : null
      } else if (event === 'event') this.queue.push(JSON.parse(text) as AgentEvent)
      else if (event === 'end') {
        this.fold()
        onEnd(this.run)
        return true
      }
      changed()
    })
  }

  /** The run with everything heard so far. */
  fold() {
    for (const event of this.queue) this.run = foldRun(this.run, event)
    this.queue = []
    return this.run
  }

  close() {
    this.stop()
  }
}

/** An id made here, like the server's: a new task or chat opens before it's saved. */
export const newId = () => `c${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`
