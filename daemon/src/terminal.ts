import type { TerminalPlace } from '@lunal/shared'
import * as p from './params.ts'
import { MethodError, type Rpc } from './rpc.ts'
import { makeShells } from './shell-host.ts'
import type { ShellEvents, SyncShell } from './shells.ts'

/*
 * The shells (shells.ts, in a process of their own: shell-host.ts), for core
 * and for browsers. Output goes to core as `terminal.data` events, keystrokes
 * come back as `terminal.input` notifications. A shell outlives the link to core: a blip, a core restart or
 * the sandbox pausing doesn't end it (a dev server in it keeps running). Core
 * picks it back up with `terminal.attach`, which brings a browser up to date
 * from where it was (shared/src/terminal-stream.ts). Shells core never comes
 * back for are closed after ORPHAN_TTL_MS without a link.
 *
 * A browser may also connect to a shell straight (direct.ts): it's the
 * shell's `viewer`, and its output goes there and no longer to core.
 */

/** How long shells outlive a link that doesn't come back. */
const ORPHAN_TTL_MS = 8 * 60 * 60_000
/** Typing in a shell connected straight tells core the sandbox is in use, at most this often. */
const ACTIVE_EVERY_MS = 10_000

/** Where a shell is, and what to draw to get there. */
export type ShellState = NonNullable<Parameters<ShellEvents['screen']>[2]>

/** A browser connected straight to a shell. */
export interface Viewer {
  output(chunk: Uint8Array): void
  /** The shell ended, or another browser took it over. */
  close(reason: 'ended' | 'replaced'): void
}

/** Who a shell's output goes to. */
interface Audience {
  viewer: Viewer | null
  /** Core shows it to a browser. An older core always gets it: it keeps its own copy. */
  core: boolean
  /** When core was last told someone typed in it straight. */
  activeAt: number
}

const audiences = new Map<string, Audience>()
/** The link to core, once registered. */
let core: Rpc | null = null

/** Answers on their way, by tag. */
const asked = new Map<string, (state: ShellState | null) => void>()
let tags = 0

const shells = makeShells({
  output: (id, data) => {
    const audience = audiences.get(id)
    if (audience?.core !== false) core?.emitTerminalData(id, data)
    audience?.viewer?.output(data)
  },
  screen: (_id, tag, state) => {
    const answer = asked.get(tag)
    asked.delete(tag)
    answer?.(state)
  },
  exit: (id, code) => {
    audiences.get(id)?.viewer?.close('ended')
    audiences.delete(id)
    core?.emit('terminal.exit', { id, code })
  },
  busy: () => void core?.emit('terminal.busy', {}),
})

/** Asks for a shell's screen. `answer` runs in its place among the output: nothing printed after it has been passed on yet. */
const sync = (id: string, params: SyncShell, answer: (state: ShellState | null) => void) => {
  const tag = `${++tags}`
  asked.set(tag, answer)
  shells.sync(id, tag, params)
}

const audienceOf = (id: string) => {
  let audience = audiences.get(id)
  if (!audience) audiences.set(id, (audience = { viewer: null, core: true, activeAt: 0 }))
  return audience
}

export interface View {
  state: ShellState
  /** Keystrokes from that browser. */
  input(data: string, n?: number): void
  resize(cols: number, rows: number): void
  /** The screen as it is now, to start the browser's over from. */
  refresh(have: TerminalPlace | undefined, done: (state: ShellState) => void): void
  detach(): void
}

/**
 * Connects a browser straight to a shell, in place of any before it, and
 * brings it up to date. `start` gets what it needs, or null when there's no
 * such shell, or no link to core to tell; its output goes to `viewer` from
 * there on. Core is told, after all the output it has had, and gets no more.
 */
export const viewTerminal = (id: string, viewer: Viewer, { client, ...params }: SyncShell, start: (view: View | null) => void) => {
  if (!core?.linked) return start(null)
  sync(id, { ...params, client }, (state) => {
    if (!state) return start(null)
    const audience = audienceOf(id)
    audience.viewer?.close('replaced')
    core?.emit('terminal.direct', { id })
    audience.viewer = viewer
    // A browser that tells places apart can ask for what it misses; an older one's core keeps a copy for it.
    if (client) audience.core = false
    const current = () => audiences.get(id)?.viewer === viewer
    start({
      state,
      input: (data, n) => {
        if (!current()) return
        shells.input(id, data, client && n ? { client, n } : undefined)
        const now = Date.now()
        if (now - audience.activeAt < ACTIVE_EVERY_MS) return
        audience.activeAt = now
        core?.emit('terminal.active', { id })
      },
      resize: (cols, rows) => current() && shells.resize(id, cols, rows),
      refresh: (have, done) => sync(id, { have, client }, (next) => next && current() && done(next)),
      detach: () => {
        if (current()) audience.viewer = null
      },
    })
  })
}

// The user's shells, for an agent's terminal tools (agents/lunal-tools.ts).

/** Every open shell, oldest first. */
export const listShells = () => shells.list()

/** The last `lines` lines a shell shows, as text: redraws and progress bars read as they look. Null when there's no such shell. */
export const readShell = (id: string, lines: number) => shells.text(id, lines)

/** Types into a shell, then waits for its answer to settle. False when there's no such shell. */
export const typeInShell = (id: string, data: string) => shells.typeAndWait(id, data)

const size = (params: Record<string, unknown>) => ({ cols: p.int(params, 'cols', 10, 500), rows: p.int(params, 'rows', 5, 200) })

const base64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')

/** What a browser core shows a shell to has, and who it is. Null from an older core. */
const syncParams = (params: Record<string, unknown>): (SyncShell & { tag: string }) | null => {
  if (params.sync === undefined) return null
  const { have, ...sync } = p.object(params.sync)
  const place = have === undefined ? undefined : p.object(have)
  return {
    tag: p.string(sync, 'tag', 64),
    client: p.optionalString(sync, 'client', 64),
    have: place && { stream: p.string(place, 'stream', 64), at: p.int(place, 'at', 0, Number.MAX_SAFE_INTEGER) },
  }
}

export const registerTerminal = (rpc: Rpc) => {
  core = rpc
  // Shells from before this daemon was started: nobody is looking at them until core says so.
  void shells.adopt?.().then((ids) => {
    for (const id of ids) if (!audiences.has(id)) audienceOf(id).core = false
  })

  /** Brings core's browser up to date: `terminal.screen`, then the output that follows. */
  const show = (id: string, { tag, ...params }: SyncShell & { tag: string }) =>
    new Promise<void>((resolve, reject) =>
      sync(id, params, (state) => {
        if (!state) return reject(new MethodError('not_found', 'No such terminal.'))
        const { data, ...rest } = state
        audienceOf(id).core = true
        rpc.emit('terminal.screen', { id, tag, ...rest, data: base64(data) })
        resolve()
      }),
    )

  rpc.on('terminal.open', async (raw) => {
    const params = p.object(raw)
    const id = p.frameId(params)
    const shown = syncParams(params)
    const history = p.optionalString(params, 'history', 256 * 1024)
    const opened = await shells
      .open({
        id,
        ...size(params),
        cwd: p.optionalPath(params, 'cwd'),
        env: p.env(params),
        kind: p.optionalString(params, 'kind', 32) ?? null,
        history: history ? new Uint8Array(Buffer.from(history, 'base64')) : undefined,
        run: p.optionalString(params, 'run', 16 * 1024),
        enter: params.enter !== false,
        waitFor: p.optionalPath(params, 'waitFor'),
        once: params.once === true,
      })
      .catch(async (error: unknown) => {
        if (!shown || !(error instanceof MethodError) || error.code !== 'exists') throw error
        // It's there already: picked up.
        await show(id, { ...shown, size: size(params) })
        return null
      })
    if (!opened) return { pid: null }
    if (opened.skipped) return opened
    if (shown) await show(id, shown)
    else if (params.unseen === true && !audiences.has(id)) audienceOf(id).core = false
    return opened
  })

  rpc.on('terminal.close', async (raw) => {
    const id = p.string(p.object(raw), 'id', 64)
    audiences.get(id)?.viewer?.close('ended')
    audiences.delete(id)
    shells.close(id)
    return null
  })

  // What each shell is doing, for core to save with the task's work.
  rpc.on('terminal.list', (raw) => shells.list(p.object(raw ?? {}).history === true))

  rpc.on('terminal.attach', async (raw) => {
    const params = p.object(raw)
    const id = p.string(params, 'id', 64)
    const shown = syncParams(params)
    if (shown) {
      await show(id, { ...shown, size: size(params) })
      return { pid: null, data: '' }
    }
    // An older core replays what it's given to its browser.
    return new Promise<{ pid: number | null; data: string }>((resolve, reject) =>
      sync(id, { size: size(params) }, (state) => {
        if (!state) return reject(new MethodError('not_found', 'No such terminal.'))
        audienceOf(id).core = true
        resolve({ pid: null, data: base64(state.data) })
      }),
    )
  })

  rpc.onNotify('terminal.unwatch', (raw) => {
    const audience = audiences.get(p.string(p.object(raw), 'id', 64))
    if (audience) audience.core = false
  })

  rpc.onNotify('terminal.input', (raw) => {
    const params = p.object(raw)
    const client = p.optionalString(params, 'client', 64)
    const from = client && params.n !== undefined ? { client, n: p.int(params, 'n', 1, Number.MAX_SAFE_INTEGER) } : undefined
    shells.input(p.string(params, 'id', 64), p.string(params, 'data', 1024 * 1024), from)
  })

  rpc.onNotify('terminal.resize', (raw) => {
    const params = p.object(raw)
    const id = p.string(params, 'id', 64)
    const { cols, rows } = size(params)
    // One connected straight says it itself, and this may be from before.
    if (!audiences.get(id)?.viewer || audiences.get(id)!.core) shells.resize(id, cols, rows)
  })

  // The link dropping doesn't end the shells (core picks them back up), unless it never returns.
  let orphaned: ReturnType<typeof setTimeout> | null = null
  rpc.onDisconnect(() => {
    if (orphaned) clearTimeout(orphaned)
    orphaned = setTimeout(() => {
      if (!rpc.linked) shells.closeAll()
    }, ORPHAN_TTL_MS)
    orphaned.unref?.()
  })
}
