import type { ExecResult } from '@lunal/shared'
import { log } from './log.ts'
import { markPathStale } from './login-path.ts'
import * as p from './params.ts'
import type { Rpc } from './rpc.ts'

/** Most output kept per stream: a noisy command can't blow up memory or the message. */
const MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_TIMEOUT_MS = 30 * 60_000
/** After a timeout kill, don't wait forever for the shell to reap. */
export const EXIT_GRACE_MS = 2_000

/** Unix exec commands still running (`detached`); ended on daemon shutdown. */
const runningGroups = new Map<number, Bun.Subprocess>()

/** Reads a stream to text, keeping the first MAX_OUTPUT_BYTES and draining the rest. */
export const readExecStream = async (stream: ReadableStream<Uint8Array>, abort: AbortSignal) => {
  const reader = stream.getReader()
  const onAbort = () => void reader.cancel().catch(() => {})
  if (abort.aborted) onAbort()
  else abort.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array[] = []
  let kept = 0
  let dropped = false
  try {
    while (!abort.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      if (kept >= MAX_OUTPUT_BYTES) {
        dropped = true
        continue
      }
      const piece = value.subarray(0, MAX_OUTPUT_BYTES - kept)
      chunks.push(piece)
      kept += piece.length
      if (piece.length < value.length) dropped = true
    }
  } catch (error) {
    if (!abort.aborted) throw error
  } finally {
    abort.removeEventListener('abort', onAbort)
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return dropped ? `${text}\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]` : text
}

export const signalExecKill = (pid: number, shellExited: boolean, kill: (pid: number, signal?: number | NodeJS.Signals) => boolean) => {
  if (shellExited) return
  if (process.platform !== 'win32') {
    try {
      kill(-pid, 'SIGKILL')
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ESRCH') log.warn('exec kill process group failed', { pid, code })
    }
  }
  try {
    kill(pid, 'SIGKILL')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ESRCH') log.warn('exec kill process failed', { pid, code })
  }
}

const killCommand = signalExecKill

/** Wait for exit after a timeout kill; return null once grace expires (tests use a hung `exited`). */
export const exitAfterTimeoutKill = async (proc: Pick<Bun.Subprocess, 'exited'>) => {
  const raced = await Promise.race([
    proc.exited.then((code) => ({ kind: 'exit' as const, code })),
    new Promise<{ kind: 'grace' }>((resolve) => setTimeout(() => resolve({ kind: 'grace' }), EXIT_GRACE_MS)),
  ])
  return raced.kind === 'exit' ? raced.code : null
}

/** Ends every exec process group still running (daemon replacement or shutdown). */
export const killRunningExecGroups = () => {
  for (const [pid, proc] of runningGroups) killCommand(pid, proc.exitCode !== null, process.kill)
  runningGroups.clear()
}

/** Runs a command in a login shell (so tools installed by nvm, pyenv… are on PATH). */
export const runCommand = async (input: {
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs: number
}): Promise<ExecResult> => {
  markPathStale()
  const proc = Bun.spawn(['bash', '-lc', input.command], {
    cwd: input.cwd,
    env: { ...process.env, ...input.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: process.platform !== 'win32',
  })
  if (proc.pid && process.platform !== 'win32') runningGroups.set(proc.pid, proc)
  let timedOut = false
  const abort = new AbortController()
  const timer = setTimeout(() => {
    timedOut = true
    abort.abort()
    if (proc.pid) killCommand(proc.pid, proc.exitCode !== null, process.kill)
  }, input.timeoutMs)
  try {
    const [stdout, stderr] = await Promise.all([readExecStream(proc.stdout, abort.signal), readExecStream(proc.stderr, abort.signal)])
    const code = timedOut ? await exitAfterTimeoutKill(proc) : await proc.exited
    return { exitCode: timedOut ? null : code, stdout, stderr, timedOut }
  } finally {
    clearTimeout(timer)
    if (proc.pid) runningGroups.delete(proc.pid)
  }
}

export const registerExec = (rpc: Rpc) =>
  rpc.on('exec', async (raw) => {
    const params = p.object(raw)
    return runCommand({
      command: p.string(params, 'command', 100_000),
      cwd: p.optionalPath(params, 'cwd'),
      env: p.env(params),
      timeoutMs: p.int(params, 'timeoutMs', 1000, MAX_TIMEOUT_MS),
    })
  })
