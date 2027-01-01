import type { ExecResult } from '@lunal/shared'
import * as p from './params.ts'
import { markPathStale } from './login-path.ts'
import type { Rpc } from './rpc.ts'

/** Most output kept per stream: a noisy command can't blow up memory or the message. */
const MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_TIMEOUT_MS = 30 * 60_000

/** Reads a stream to text, keeping the first MAX_OUTPUT_BYTES and draining the rest. */
const collect = async (stream: ReadableStream<Uint8Array>) => {
  const chunks: Uint8Array[] = []
  let kept = 0
  let dropped = false
  for await (const chunk of stream) {
    if (kept >= MAX_OUTPUT_BYTES) {
      dropped = true
      continue
    }
    const piece = chunk.subarray(0, MAX_OUTPUT_BYTES - kept)
    chunks.push(piece)
    kept += piece.length
    if (piece.length < chunk.length) dropped = true
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return dropped ? `${text}\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]` : text
}

/** Runs a command in a login shell (so tools installed by nvm, pyenv… are on PATH). */
export const runCommand = async (input: {
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs: number
}): Promise<ExecResult> => {
  const proc = Bun.spawn(['bash', '-lc', input.command], {
    cwd: input.cwd,
    env: { ...process.env, ...input.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill('SIGKILL')
  }, input.timeoutMs)
  try {
    const [stdout, stderr, code] = await Promise.all([collect(proc.stdout), collect(proc.stderr), proc.exited])
    return { exitCode: timedOut ? null : code, stdout, stderr, timedOut }
  } finally {
    clearTimeout(timer)
    markPathStale()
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
