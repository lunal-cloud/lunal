import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { DAEMON_TERMINAL_PATH, TerminalPacer, type TerminalPlace, type TerminalState } from '@lunal/shared'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { z } from 'zod'
import { clerkEnabled } from '../config/env.js'
import { clerk } from '../lib/clerk.js'
import { terminalTicket } from '../lib/crypto.js'
import { HttpError } from '../lib/http-error.js'
import { authorizedPartiesFor, isAllowedOrigin, isNativeAzp, isNativeSocket } from '../lib/origins.js'
import { prisma } from '../lib/prisma.js'
import { cliSession, isCliToken } from './cli-session-service.js'
import { callDaemon, daemonStatus, daemonTokenVersion, followDaemon, notifyDaemon, waitForDaemon } from './daemon-gateway.js'
import { ensureDaemon } from './daemon-service.js'
import { freshenGitLogin } from './git-login.js'
import { daemonSocketUrl, getSandboxBrowserUrl, sandboxToucher, withSandboxAwake } from './sandbox-service.js'
import { liveSharedVars } from './sandbox-vars.js'
import { taskSandbox } from './task-service.js'
import { getOrProvisionUser } from './user-service.js'

/*
 * Interactive terminals: browser (xterm.js) ⇄ WebSocket ⇄ here ⇄ the
 * sandbox's daemon, which runs the shell in a PTY and keeps its screen.
 *
 * A shell outlives the WebSocket: leaving the page, a refresh or a dropped
 * connection only detaches it, so a dev server running in it keeps running.
 * The browser names its terminal (`terminal`, a UUID it remembers), and
 * connecting with a name that's still alive reattaches: it says what it has
 * drawn and gets only what it missed, or the screen as it is now
 * (shared/src/terminal-stream.ts). Only an explicit `close`, the shell
 * exiting, its sandbox ending, or sitting detached for DETACHED_TTL_MS ends
 * one. Nothing of a shell's output is kept here: when the daemon dials back,
 * or core restarts, the shell is picked up again where the browser was.
 *
 * Browsers can't set headers on a WebSocket, so the Clerk token arrives as
 * the first message and is verified exactly like an HTTP request's.
 *
 * Client → server (text, JSON):
 *   { type: 'hello', token }                        signs in ahead of time: the `auth` after it is answered at once
 *   { type: 'auth', token, terminal, cols, rows, wake?, ifFree?, flow?, direct?, sync?, straight? }   within AUTH_TIMEOUT_MS;
 *                                                  wake: the person is active, so a sleeping sandbox may be
 *                                                  brought back (else a reconnect leaves it be: 'asleep');
 *                                                  ifFree: nobody is looking yet, so it isn't taken from a window
 *                                                  that has it (else the newest wins);
 *                                                  flow: it acks what it draws, so output is paced (TerminalPacer);
 *                                                  direct: it can take the shell straight from the daemon;
 *                                                  sync: { client, have? }: it tells places in the output apart,
 *                                                  numbers its keystrokes under `client`, and has drawn up to `have`;
 *                                                  straight: it's connected to the daemon as it is, and needs no output
 *   { type: 'input', data, n? }                     keystrokes / paste, numbered with sync
 *   { type: 'ack', bytes }                          this much more output drawn (with flow)
 *   { type: 'resize', cols, rows }
 *   { type: 'sync', have? }                         send what comes after `have`, or the whole screen
 *   { type: 'direct-off', have? }                   the daemon's straight link failed or dropped: back to this one
 *   { type: 'direct-on' }                           it would take the shell straight again
 *   { type: 'close' }                               kill the shell (closing the socket only detaches)
 *   { type: 'ping' }                                is anyone there?
 * Server → client:
 *   binary frames                         terminal output
 *   { type: 'exit', code } | { type: 'error', message, code? }   code 'taken': another window has it now;
 *                                         'asleep': the sandbox is, until someone's back
 *   { type: 'reconnecting' }              the sandbox's link dropped; a screen follows when it's back
 *   { type: 'pong' }
 *   { type: 'direct', url, ticket }       the shell can be had straight from the daemon (DAEMON_TERMINAL_PORT in @lunal/shared)
 *   with sync:
 *   { type: 'screen', stream, at, reset, cols, rows, typed }   the next binary frame is the screen as of `at` (reset),
 *                                         or else the output from `at` on; typed: the last keystrokes that arrived
 *   without (the CLI, the mobile app):
 *   { type: 'ready' }
 *   { type: 'reset' }                     clear the screen: the next binary frame is the shell's
 *   { type: 'switched' }                  output now comes straight: none more here
 */

const PATH = /^\/api\/tasks\/([^/?]{1,64})\/terminal$/
const AUTH_TIMEOUT_MS = 10_000
const MAX_MESSAGE_BYTES = 1024 * 1024
const MAX_INPUT_LENGTH = 256 * 1024
const MAX_TERMINALS_PER_USER = 10
/** A ping this often keeps proxies and tunnels from dropping an idle terminal. */
const KEEPALIVE_MS = 25_000
/** Output kept per shell for a daemon too old to keep its screen. */
const MAX_KEPT_BYTES = 512 * 1024
/** How long a shell nobody is attached to keeps running. */
const DETACHED_TTL_MS = 8 * 60 * 60_000
/** How long a lost daemon link gets to come back by itself before the browser is told. */
const RELINK_WAIT_MS = 2 * 60_000
/** …and how long a browser nobody is at waits for it, before its sandbox counts as asleep. */
const DIAL_BACK_MS = 30_000

const size = { cols: z.number().int().min(10).max(500), rows: z.number().int().min(5).max(200) }
const place = z.object({ stream: z.string().min(1).max(64), at: z.number().int().min(0) })
const clientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), token: z.string().min(1).max(8192) }),
  z.object({
    type: z.literal('auth'),
    token: z.string().max(8192),
    terminal: z.uuid(),
    wake: z.boolean().optional(),
    ifFree: z.boolean().optional(),
    flow: z.boolean().optional(),
    direct: z.boolean().optional(),
    sync: z.object({ client: z.string().min(1).max(64), have: place.optional() }).optional(),
    straight: z.boolean().optional(),
    ...size,
  }),
  z.object({ type: z.literal('sync'), have: place.optional() }),
  z.object({ type: z.literal('direct-off'), have: place.optional() }),
  z.object({ type: z.literal('direct-on') }),
  z.object({
    type: z.literal('ack'),
    bytes: z
      .number()
      .int()
      .min(0)
      .max(1 << 30),
  }),
  z.object({ type: z.literal('input'), data: z.string().max(MAX_INPUT_LENGTH), n: z.number().int().min(1).optional() }),
  z.object({ type: z.literal('resize'), ...size }),
  z.object({ type: z.literal('close') }),
  z.object({ type: z.literal('ping') }),
])
type AuthMessage = Extract<z.infer<typeof clientMessage>, { type: 'auth' }>

/**
 * A shell's output from the daemon: bytes in a binary frame, or base64 from a
 * daemon older than those. Checked by hand: it's the busiest stream there is.
 */
const outputOf = (data: unknown, id: string): Buffer | null => {
  if (typeof data !== 'object' || data === null || (data as { id?: unknown }).id !== id) return null
  const bytes = (data as { data?: unknown }).data
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return typeof bytes === 'string' ? Buffer.from(bytes, 'base64') : null
}

/** The shell an event from the daemon is about. */
const shellOf = (data: unknown) => (typeof data === 'object' && data !== null ? (data as { id?: unknown }).id : undefined)

// From the daemon: checked before use.
const exitEvent = z.object({ id: z.string(), code: z.number().int().nullable() })
const screenEvent = place.extend({
  tag: z.string(),
  reset: z.boolean(),
  cols: z.number().int(),
  rows: z.number().int(),
  typed: z.number().int().min(0),
  data: z.string(),
})

/** What brings a browser up to date. */
type Screen = TerminalState & { data: Buffer }

/** A browser attached to a shell. */
interface Viewer {
  socket: WebSocket
  /** Its name for itself, when it tells places in the output apart. */
  client: string | null
  /** Paces output to it, when it acks what it draws. */
  pacer: TerminalPacer | null
  /** It can take the shell straight from the daemon. */
  takesDirect: boolean
  /** It has been offered that… */
  offered: boolean
  /** …and takes its output that way now: none is sent from here. */
  direct: boolean
  /** Brought up to date from here: output goes to it as it comes. */
  live: boolean
  /** What it has been sent, or said it has. */
  has: TerminalPlace | null
}

/** A running shell, whether or not a browser is attached to it. */
interface Shell {
  /** The browser's name for it, and its id on the daemon. */
  id: string
  userId: string
  taskId: string
  sandboxId: string | null
  /** Open on the daemon, and listened to. False while the daemon's link is down. */
  linked: boolean
  /** It has been open: failing to reach it now doesn't mean it's gone. */
  opened: boolean
  /** Ended: nothing more to do with it. */
  dead: boolean
  /** A link being made, shared by whoever asks meanwhile. */
  linking: Promise<void> | null
  /** The size it was last given, to pick it up again at. */
  cols: number
  rows: number
  viewer: Viewer | null
  /** The screen its viewer is waiting for, by tag: output until then is in it. */
  asked: string | null
  /** Its recent output, where the daemon is too old to keep its screen. */
  kept: { stream: string; at: number; chunks: Buffer[]; bytes: number } | null
  unfollow: (() => void) | null
  /** Typing keeps a sandbox that pauses when idle awake. */
  touch: (() => void) | null
  /** Ends it if nobody comes back. */
  expiry: ReturnType<typeof setTimeout> | null
}

const shells = new Map<string, Shell>()
/** Live shells per user (attached or not). */
const openByUser = new Map<string, number>()

const send = (socket: WebSocket, message: object) => {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
}

/** Sends a final status message and closes. */
const fail = (socket: WebSocket, message: string, code?: 'taken' | 'asleep') => {
  send(socket, { type: 'error', message, code })
  socket.close(1008, 'error')
}

/** Same checks as requireAuth, for a token that didn't come in a header. `native`: it may be the mobile app's, whose tokens name no origin. */
const authenticate = async (token: string, origin: string | undefined, native: boolean) => {
  if (isCliToken(token)) {
    const user = (await cliSession(token))?.user
    return user && !user.blocked && user.emailVerified ? user : null
  }
  if (!clerkEnabled) return null
  const state = await clerk.authenticateRequest(
    new Request('http://localhost/api/terminal', { headers: { authorization: `Bearer ${token}` } }),
    { authorizedParties: native ? [] : authorizedPartiesFor(origin), acceptsToken: 'session_token' },
  )
  const auth = state.toAuth()
  if (!auth?.isAuthenticated || !auth.userId) return null
  if (native && !isNativeAzp(auth.sessionClaims.azp, origin)) return null
  const user = await getOrProvisionUser(auth.userId)
  if (!user || user.blocked || !user.emailVerified) return null
  return user
}

const TAKEN = 'This terminal is open in another window.'
const asleep = () => new HttpError(409, 'sandbox_asleep', 'The sandbox is asleep.')

/** Tells a browser why it can't have its shell. */
const failWith = (socket: WebSocket, error: unknown) =>
  fail(
    socket,
    error instanceof HttpError ? error.message : 'Couldn’t open a terminal in this sandbox.',
    error instanceof HttpError && error.code === 'sandbox_asleep' ? 'asleep' : undefined,
  )

/** Starts the countdown to ending a shell nobody is attached to. */
const scheduleExpiry = (shell: Shell) => {
  if (shell.expiry) clearTimeout(shell.expiry)
  shell.expiry = setTimeout(() => destroyShell(shell), DETACHED_TTL_MS)
  shell.expiry.unref()
}

const stopFollowing = (shell: Shell) => {
  shell.unfollow?.()
  shell.unfollow = null
  shell.linked = false
  shell.asked = null
  if (shell.viewer) shell.viewer.live = false
}

const closeOnDaemon = async ({ id, taskId, sandboxId }: Shell) => {
  // One not reached yet since core started may still be running there.
  const at = sandboxId ?? (await prisma.task.findUnique({ where: { id: taskId }, select: { sandboxId: true } }))?.sandboxId
  if (at) await callDaemon(at, 'terminal.close', { id })
}

/** Ends a shell: closes it on the daemon (unless that's what ended it) and lets go of whoever is attached. */
const destroyShell = (shell: Shell, { ended = false } = {}) => {
  if (shell.dead) return
  shell.dead = true
  if (shell.expiry) clearTimeout(shell.expiry)
  shell.expiry = null
  stopFollowing(shell)
  if (!ended) void closeOnDaemon(shell).catch(() => {})
  if (shells.get(shell.id) === shell) shells.delete(shell.id)
  const open = (openByUser.get(shell.userId) ?? 1) - 1
  if (open > 0) openByUser.set(shell.userId, open)
  else openByUser.delete(shell.userId)
  const { viewer } = shell
  shell.viewer = null
  viewer?.socket.close(1000, 'closed')
}

/** Ends all of someone's shells, and tells whoever is attached why. */
export const endUserTerminals = (userId: string, why: string) => {
  for (const shell of [...shells.values()]) {
    if (shell.userId !== userId) continue
    if (shell.viewer) fail(shell.viewer.socket, why)
    destroyShell(shell)
  }
}

/** Brings the browser to where the shell is; its output follows from there. */
const show = (shell: Shell, viewer: Viewer, { data, ...state }: Screen) => {
  const { socket, pacer } = viewer
  if (viewer.client) send(socket, { type: 'screen', ...state })
  else if (state.reset) send(socket, { type: 'reset' })
  // What was held for it is in `data` too.
  pacer?.reset()
  if (socket.readyState === socket.OPEN) socket.send(data, { binary: true })
  pacer?.replayed(data.length)
  viewer.has = { stream: state.stream, at: state.reset ? state.at : state.at + data.length }
  viewer.direct = false
  viewer.live = true
  if (!viewer.client) send(socket, { type: 'ready' })
  if (!viewer.offered) void offerDirect(shell, viewer)
}

/** The screen from what's kept here, for a daemon that doesn't keep it. */
const screenKept = (shell: Shell, { stream, at, chunks }: NonNullable<Shell['kept']>): Screen => ({
  stream,
  at,
  reset: true,
  cols: shell.cols,
  rows: shell.rows,
  // It doesn't say, so nothing is sent again.
  typed: Number.MAX_SAFE_INTEGER,
  data: Buffer.concat(chunks),
})

/** Names the screen its viewer waits for, as the daemon takes it. */
const ask = (shell: Shell, viewer: Viewer, have: TerminalPlace | null) => {
  viewer.live = false
  shell.asked = randomUUID()
  return { tag: shell.asked, client: viewer.client ?? undefined, have: have ?? undefined }
}

/** Brings the attached browser up to date: what it missed after `have`, or the whole screen. */
const sync = async (shell: Shell, viewer: Viewer, have: TerminalPlace | null) => {
  if (!shell.linked || shell.viewer !== viewer) return
  if (shell.kept) return show(shell, viewer, screenKept(shell, shell.kept))
  const asked = ask(shell, viewer, have)
  try {
    await callDaemon(shell.sandboxId!, 'terminal.attach', { id: shell.id, cols: shell.cols, rows: shell.rows, sync: asked })
  } catch {
    // Its link dropped, and is being made again; or else the browser starts over.
    if (shell.linked && shell.asked === asked.tag) fail(viewer.socket, 'Disconnected from the sandbox.')
  }
}

/** Offers a browser the shell straight from the daemon, where the sandbox's provider has a URL for its port. */
const offerDirect = async (shell: Shell, viewer: Viewer) => {
  const { sandboxId } = shell
  const daemon = sandboxId ? daemonStatus(sandboxId) : null
  if (!viewer.takesDirect || !sandboxId || !daemon?.connected || !daemon.terminalPort) return
  // An older daemon's straight link can't say where in the output it is.
  if (viewer.client && !daemon.terminalSync) return
  viewer.offered = true
  const base = await getSandboxBrowserUrl(shell.userId, sandboxId, daemon.terminalPort).catch(() => null)
  // The daemon that will check the ticket: it may have changed while the URL was fetched.
  const version = daemonTokenVersion(sandboxId)
  if (!base || version === undefined || shell.dead || shell.viewer !== viewer || shell.sandboxId !== sandboxId) return
  send(viewer.socket, {
    type: 'direct',
    url: daemonSocketUrl(base, DAEMON_TERMINAL_PATH),
    ticket: terminalTicket(sandboxId, version, shell.id),
  })
}

/** Listens to the sandbox's daemon for this shell's output and its end. */
const follow = (shell: Shell) => {
  shell.unfollow?.()
  shell.unfollow = followDaemon(shell.sandboxId!, {
    onEvent: (event, data) => {
      if (event === 'terminal.data') {
        const chunk = outputOf(data, shell.id)
        if (!chunk) return
        const { kept, viewer } = shell
        if (kept) {
          kept.at += chunk.length
          kept.chunks.push(chunk)
          kept.bytes += chunk.length
          while (kept.bytes > MAX_KEPT_BYTES && kept.chunks.length > 1) kept.bytes -= kept.chunks.shift()!.length
        }
        if (!viewer?.live || viewer.direct) return
        if (viewer.pacer) viewer.pacer.push(chunk)
        else deliver(viewer, chunk)
      } else if (event === 'terminal.screen') {
        const { viewer, asked } = shell
        if (!viewer || !asked || shellOf(data) !== shell.id) return
        const parsed = screenEvent.safeParse(data)
        if (!parsed.success || parsed.data.tag !== asked) return
        shell.asked = null
        const { tag: _tag, data: bytes, ...state } = parsed.data
        show(shell, viewer, { ...state, data: Buffer.from(bytes, 'base64') })
      } else if (event === 'terminal.direct') {
        // The browser connected straight to the daemon; all output before this has come here. Once the browser
        // has it all, the rest comes that way.
        const { viewer } = shell
        if (shellOf(data) !== shell.id || !viewer?.offered || viewer.direct) return
        if (!viewer.client) {
          viewer.pacer?.drain()
          send(viewer.socket, { type: 'switched' })
        }
        viewer.direct = true
      } else if (event === 'terminal.active') {
        // Typed into straight.
        if (shellOf(data) === shell.id) shell.touch?.()
      } else if (event === 'terminal.exit') {
        const parsed = exitEvent.safeParse(data)
        if (!parsed.success || parsed.data.id !== shell.id) return
        if (shell.viewer) send(shell.viewer.socket, { type: 'exit', code: parsed.data.code })
        destroyShell(shell, { ended: true })
      }
    },
    // The daemon's link dropped (a blip, core restarting, the sandbox pausing). The shell lives on in the sandbox:
    // give the daemon a while to dial back, then pick the shell up again.
    onDisconnect: () => {
      stopFollowing(shell)
      if (shell.dead) return
      const { viewer } = shell
      if (viewer && !(viewer.client && viewer.direct)) send(viewer.socket, { type: 'reconnecting' })
      void (async () => {
        const back = await waitForDaemon(shell.sandboxId!, RELINK_WAIT_MS)
        if (shell.dead || shell.linked || shell.linking) return
        try {
          // It's back, or its sandbox was replaced meanwhile: carry on there.
          if (back || (await movedOn(shell))) return await connect(shell, !back)
        } catch {
          // Told below.
        }
        // The browser can retry, which also wakes a paused sandbox.
        if (shell.viewer && !shell.linked) fail(shell.viewer.socket, 'Disconnected from the sandbox.')
      })()
    },
  })
}

/** Output on its way to a browser. */
const deliver = (viewer: Viewer, chunk: Uint8Array) => {
  if (viewer.has) viewer.has.at += chunk.length
  if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(chunk, { binary: true })
}

/** Whether the shell's task has a new sandbox (its last was saved and replaced). */
const movedOn = async (shell: Shell) => {
  const task = await prisma.task.findUnique({ where: { id: shell.taskId }, select: { sandboxId: true } })
  return !!task?.sandboxId && task.sandboxId !== shell.sandboxId
}

/** What a shell opened in place of one that's gone says first. */
const RESTARTED = Buffer.from('\x1b[2mThe sandbox restarted. This is a new shell.\x1b[0m\r\n').toString('base64')

/**
 * Links the shell to its sandbox's daemon: picks up the one it keeps, or opens
 * it. The browser attached meanwhile is brought up to date as part of it.
 */
const link = async (shell: Shell) => {
  const sandboxId = shell.sandboxId!
  const daemon = daemonStatus(sandboxId)
  const keepsScreen = daemon.connected && daemon.terminalSync
  const size = { id: shell.id, cols: shell.cols, rows: shell.rows }
  follow(shell) // before asking, so nothing is missed in between
  try {
    const { viewer } = shell
    if (keepsScreen && shell.opened && (!viewer || viewer.direct)) {
      // Nobody to show it to from here: only whether it's still there.
      const open = await callDaemon(sandboxId, 'terminal.list', {})
      if (open.some(({ id }) => id === shell.id)) {
        shell.linked = true
        return
      }
      if (!shell.viewer) return destroyShell(shell, { ended: true })
      shell.viewer.direct = false
    }
    const asked = () => (keepsScreen && shell.viewer ? ask(shell, shell.viewer, shell.viewer.has) : undefined)
    const isNew = keepsScreen && !shell.opened && !shell.viewer?.has
    // Opening one that's there picks it up, so a new one takes one trip.
    const picked = isNew
      ? null
      : await callDaemon(sandboxId, 'terminal.attach', { ...size, sync: asked() }).catch((error: unknown) => {
          // No such shell: it never existed, or the sandbox restarted.
          if (error instanceof HttpError && (error.code === 'daemon_not_found' || error.code === 'daemon_unknown_method')) return null
          throw error
        })
    if (!picked) {
      const [sandbox, vars] = await Promise.all([
        prisma.sandbox.findUnique({ where: { id: sandboxId }, select: { repoPath: true } }),
        liveSharedVars(sandboxId),
      ])
      await callDaemon(sandboxId, 'terminal.open', {
        ...size,
        cwd: sandbox?.repoPath ?? undefined,
        env: vars,
        history: isNew || (!shell.opened && !shell.viewer?.has) ? undefined : RESTARTED,
        sync: asked(),
      })
    }
    shell.linked = true
    shell.opened = true
    if (keepsScreen) shell.kept = null
    else {
      const data = Buffer.from(picked?.data ?? '', 'base64')
      shell.kept = { stream: randomUUID(), at: data.length, chunks: [data], bytes: data.length }
    }
  } catch (error) {
    stopFollowing(shell)
    throw error
  }
  if (shell.dead) {
    // Killed while it was linking.
    void callDaemon(sandboxId, 'terminal.close', { id: shell.id }).catch(() => {})
    stopFollowing(shell)
  }
}

/** Finds the task's sandbox, gets it up if the person is there (`wake`), and links the shell to it. */
const reach = async (shell: Shell, wake: boolean) => {
  const { userId, taskId } = shell
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (!task) throw new HttpError(404, 'not_found', 'Task not found.')
  const live = task.sandbox && task.sandbox.status !== 'TERMINATED' && task.sandbox.status !== 'ERROR' ? task.sandbox : null
  let id = live?.id
  if (!id || !daemonStatus(id).connected) {
    if (wake) {
      const current = await taskSandbox(userId, taskId, { wait: true })
      id = current.id
      // Wakes it if paused and gets its daemon connected, before the shell opens.
      await withSandboxAwake(userId, current.id, 60_000, () => ensureDaemon(userId, current.id))
    } else if (!id || live!.status === 'STOPPED' || !(await waitForDaemon(id, DIAL_BACK_MS))) {
      // Left asleep until the person is back: a page left open would wake it each time it's put to sleep.
      throw asleep()
    }
  }
  if (shell.dead) return
  const sandboxId = id
  if (shell.sandboxId !== sandboxId) shell.touch = null
  shell.sandboxId = sandboxId
  // Not waited for: the shell doesn't need them to open.
  if (!shell.touch)
    void sandboxToucher(userId, sandboxId)
      .then((touch) => {
        if (shell.sandboxId !== sandboxId) return
        shell.touch = touch
        if (wake) touch()
      })
      .catch(() => {})
  else if (wake) shell.touch()
  const { terminalPort } = daemonStatus(sandboxId) as { terminalPort?: number | null }
  if (terminalPort && shell.viewer?.takesDirect) void getSandboxBrowserUrl(userId, sandboxId, terminalPort).catch(() => {})
  freshenLogin(shell)
  await link(shell)
}

/**
 * A push from a terminal logs in with the git helper's token: freshened if it's
 * getting old, on opening one and on coming back to it, maybe hours later.
 */
const freshenLogin = ({ userId, sandboxId }: Shell) => void (sandboxId && freshenGitLogin(userId, sandboxId).catch(() => {}))

/** `reach`, one at a time; whoever asks meanwhile shares it. */
const connect = (shell: Shell, wake: boolean): Promise<void> => {
  shell.linking ??= (async () => {
    await null // so `linking` is set before anything below can finish
    try {
      await reach(shell, wake)
    } finally {
      shell.linking = null
    }
  })()
  return shell.linking
}

/** The shells running in a task's sandbox, for the browser to show tabs for (ones opened for it, on another device). */
export const listTaskTerminals = async (userId: string, taskId: string) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, select: { sandboxId: true } })
  if (!task) throw new HttpError(404, 'not_found', 'Task not found.')
  // Not woken for this: a sandbox that isn't connected has none to show.
  if (!task.sandboxId || !daemonStatus(task.sandboxId).connected) return []
  const list = await callDaemon(task.sandboxId, 'terminal.list', {}).catch(() => [])
  return list.map(({ id, kind }) => ({ id, kind }))
}

/** Registers a shell; `connect` opens it. */
const createShell = (userId: string, taskId: string, id: string, cols: number, rows: number): Shell => {
  const shell: Shell = {
    id,
    userId,
    taskId,
    sandboxId: null,
    linked: false,
    opened: false,
    dead: false,
    linking: null,
    cols,
    rows,
    viewer: null,
    asked: null,
    kept: null,
    unfollow: null,
    touch: null,
    expiry: null,
  }
  shells.set(id, shell)
  openByUser.set(userId, (openByUser.get(userId) ?? 0) + 1)
  scheduleExpiry(shell)
  return shell
}

type User = NonNullable<Awaited<ReturnType<typeof authenticate>>>

const handleConnection = (socket: WebSocket, taskId: string, origin: string | undefined, native: boolean) => {
  /** The shell this browser is attached to, and it there. */
  let shell: Shell | null = null
  let viewer: Viewer | null = null
  let starting = false
  /** Told to end the shell before it was found. */
  let ending = false
  /** Who signed in ahead. */
  let known: Promise<User | null> | null = null

  const authTimer = setTimeout(() => fail(socket, 'Authentication timed out.'), AUTH_TIMEOUT_MS)
  // Idle connections get dropped by proxies and tunnels; a ping now and then keeps this one open.
  const keepalive = setInterval(() => {
    if (socket.readyState === socket.OPEN) socket.ping()
  }, KEEPALIVE_MS)
  keepalive.unref()

  const signIn = (token: string) => authenticate(token, origin, native).catch(() => null)

  /** Attaches this browser: brought up to date, then live. One browser at a time: the newest wins. */
  const attach = async (to: Shell, message: AuthMessage) => {
    const { cols, rows, wake = false, flow, direct = false, sync: synced, straight = false } = message
    const mine: Viewer = {
      socket,
      client: synced?.client ?? null,
      pacer: flow ? new TerminalPacer({ send: (chunk) => deliver(mine, chunk), resync: () => void sync(to, mine, null) }) : null,
      takesDirect: direct,
      offered: straight,
      direct: straight,
      live: false,
      has: synced?.have ?? null,
    }
    const previous = to.viewer
    if (message.ifFree && previous && previous.client !== mine.client && previous.socket.readyState === WebSocket.OPEN)
      return fail(socket, TAKEN, 'taken')
    shell = to
    viewer = to.viewer = mine
    to.asked = null
    to.cols = cols
    to.rows = rows
    if (to.expiry) clearTimeout(to.expiry)
    to.expiry = null
    if (previous) fail(previous.socket, TAKEN, 'taken')
    // It's connected to the daemon as it is, so there is one.
    if (straight) to.opened = true

    try {
      // Being linked for another browser, or for this one before: that one may not have wanted it woken.
      if (to.linking) await to.linking.catch(() => {})
      const wasLinked = to.linked
      if (!wasLinked && !to.dead) await connect(to, wake)
      if (to.dead || to.viewer !== mine) return
      if (wasLinked) {
        if (wake) to.touch?.()
        freshenLogin(to)
      }
      // The link brought along whoever was attached as it was made.
      if (!mine.live && !mine.direct) await sync(to, mine, mine.has)
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('[terminal]', taskId, error)
      if (to.viewer !== mine) return
      failWith(socket, error)
      // One that couldn't even open is just gone.
      if (!to.opened) destroyShell(to)
    }
  }

  const start = async (message: AuthMessage) => {
    starting = true
    const user = (await known) ?? (await signIn(message.token))
    clearTimeout(authTimer)
    if (!user) return fail(socket, 'Sign in again to use the terminal.')
    if (socket.readyState !== socket.OPEN) return

    // No await between looking and registering, so two connections naming the same terminal share one shell.
    const { terminal, cols, rows } = message
    let found = shells.get(terminal)
    if (found) {
      if (found.userId !== user.id || found.taskId !== taskId) return fail(socket, 'Terminal not found.')
    } else {
      if ((openByUser.get(user.id) ?? 0) >= MAX_TERMINALS_PER_USER)
        return fail(socket, `You can have up to ${MAX_TERMINALS_PER_USER} terminals running. Kill one to open another.`)
      found = createShell(user.id, taskId, terminal, cols, rows)
    }
    if (ending) {
      socket.close(1000, 'closed')
      return destroyShell(found)
    }
    await attach(found, message)
  }

  socket.on('message', (raw: RawData, isBinary) => {
    if (isBinary) return
    let parsed
    try {
      parsed = clientMessage.safeParse(JSON.parse(raw.toString()))
    } catch {
      return
    }
    if (!parsed.success) return
    const message = parsed.data

    if (message.type === 'hello') {
      if (starting || known) return
      known = signIn(message.token)
      void known.then((user) => user && clearTimeout(authTimer))
      return
    }
    if (message.type === 'auth') {
      if (!starting) void start(message)
      return
    }
    if (message.type === 'ping') return send(socket, { type: 'pong' })
    if (message.type === 'close' && starting && !shell) ending = true
    if (!shell || !viewer || shell.viewer !== viewer) return
    switch (message.type) {
      case 'close':
        return destroyShell(shell)
      case 'ack':
        return viewer.pacer?.ack(message.bytes)
      case 'sync':
        viewer.has = message.have ?? null
        return void sync(shell, viewer, viewer.has)
      case 'direct-on':
        if (!viewer.direct) void offerDirect(shell, viewer)
        return
      case 'direct-off':
        // Never switched (a late switch is ignored), or switched and dropped: from here again.
        viewer.offered = false
        if (viewer.client) viewer.has = message.have ?? null
        else if (!viewer.direct) return
        viewer.direct = false
        // So it isn't offered what just failed: a browser asks for that itself.
        viewer.offered = true
        return void sync(shell, viewer, viewer.client ? viewer.has : null)
      case 'resize':
        shell.cols = message.cols
        shell.rows = message.rows
        // Taken straight, it's resized that way.
        if (shell.linked && !(viewer.client && viewer.direct))
          notifyDaemon(shell.sandboxId!, 'terminal.resize', { id: shell.id, cols: message.cols, rows: message.rows })
        return
      case 'input':
        // Numbered ones are sent again once it's linked.
        if (!shell.linked) return
        notifyDaemon(shell.sandboxId!, 'terminal.input', {
          id: shell.id,
          data: message.data,
          ...(viewer.client && message.n && { client: viewer.client, n: message.n }),
        })
        shell.touch?.()
    }
  })

  socket.on('close', () => {
    clearTimeout(authTimer)
    clearInterval(keepalive)
    // Only detaches: the shell keeps running for the next visit.
    if (!shell || !viewer || shell.viewer !== viewer) return
    shell.viewer = null
    shell.asked = null
    if (shell.dead) return
    if (shell.linked) notifyDaemon(shell.sandboxId!, 'terminal.unwatch', { id: shell.id })
    scheduleExpiry(shell)
  })
  socket.on('error', () => socket.terminate())
}

/**
 * Terminal WebSockets. `handleUpgrade` takes the HTTP upgrades for terminal
 * paths and returns false for anything else, so other WebSocket routes can
 * share the server.
 */
export const createTerminalServer = () => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = PATH.exec(req.url?.split('?')[0] ?? '')
    if (!match) return false
    // Cross-site WebSocket hijacking: only our own web origins and the mobile app may connect.
    const origin = req.headers.origin
    const native = isNativeSocket(origin, req.headers.host, req.headers['x-forwarded-host'])
    if (!isAllowedOrigin(origin) && !native) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return true
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleConnection(ws, match[1]!, origin, native))
    return true
  }

  return { wss, handleUpgrade }
}
