import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'

/** Thrown when the user cancels the login prompt (e.g. Ctrl+C). */
export class CancelledError extends Error {
  readonly exitCode = 130
  constructor(message = 'Cancelled.') {
    super(message)
  }
}

/** The token in what `claude setup-token` printed: its screen's colors and line wraps taken out. */
export const claudeToken = (output: string): string | null => {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, '')
  const start = plain.lastIndexOf('sk-ant-oat')
  if (start < 0) return null
  // Spaces may come as cursor moves (taken out above), so the next line ("Store this token
  // securely…") can run straight on from the token: cut where its words start, spaced or not.
  const joined = plain.slice(start).replace(/\s+/g, '')
  const end = joined.search(/Storethistoken/i)
  return /^sk-ant-oat\d*-[\w-]{95,}/.exec(end < 0 ? joined : joined.slice(0, end))?.[0] ?? null
}

/** Reads the Windows clipboard via PowerShell. */
export const readWindowsClipboard = (): string => {
  const result = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return result.status === 0 ? result.stdout : ''
}

/**
 * Reads the Windows token input: an empty Enter reads the clipboard; pasted
 * text is read until a full token is formed, a blank line, or "Store this token".
 * EOF (`null`) cancels instead of falling back to the clipboard.
 */
export const readWindowsTokenInput = async (
  readLine: (timeoutMs?: number) => Promise<string | null>,
  readClipboard: () => string = readWindowsClipboard,
  pasteSettleMs = 100,
): Promise<{ output: string; fromClipboard: boolean }> => {
  const first = await readLine()
  if (first === null) throw new CancelledError()
  if (first.trim() === '') {
    return { output: readClipboard(), fromClipboard: true }
  }
  const lines = [first]
  if (!/Store\s*this\s*token/i.test(first)) {
    for (;;) {
      const hasToken = claudeToken(lines.join('\n')) !== null
      const next = await readLine(hasToken ? pasteSettleMs : undefined)
      if (next === null) {
        if (hasToken) break
        throw new CancelledError()
      }
      if (next.trim() === '') break
      lines.push(next)
      if (/Store\s*this\s*token/i.test(next)) break
    }
  }
  return { output: lines.join('\n'), fromClipboard: false }
}

export interface PromptWindowsOptions {
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  readClipboard?: () => string
  pasteSettleMs?: number
}

/** Prompts on stderr using readline, supporting Ctrl+C cancel, multi-line paste, or Enter-to-read-clipboard. */
export const promptWindowsToken = async (options: PromptWindowsOptions = {}): Promise<{ output: string; fromClipboard: boolean }> => {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stderr
  const readClipboard = options.readClipboard ?? readWindowsClipboard
  const pasteSettleMs = options.pasteSettleMs ?? 100

  output.write('\nCopy the token Claude Code printed above, then press Enter (or paste it here): ')
  const rl = createInterface({ input, output })
  const queue: string[] = []
  let closed = false
  let cancelled = false
  let waiting: ((line: string | null) => void) | null = null
  let rejectWaiting: ((err: Error) => void) | null = null

  rl.on('SIGINT', () => {
    cancelled = true
    closed = true
    if (rejectWaiting) {
      const rej = rejectWaiting
      waiting = null
      rejectWaiting = null
      rej(new CancelledError())
    }
    rl.close()
  })

  rl.on('line', (line) => {
    if (waiting) {
      const resolve = waiting
      waiting = null
      rejectWaiting = null
      resolve(line)
    } else {
      queue.push(line)
    }
  })

  rl.once('close', () => {
    closed = true
    if (rejectWaiting && cancelled) {
      const rej = rejectWaiting
      waiting = null
      rejectWaiting = null
      rej(new CancelledError())
    } else if (waiting) {
      const resolve = waiting
      waiting = null
      rejectWaiting = null
      resolve(null)
    }
  })

  const nextLine = (timeoutMs?: number) => {
    if (cancelled) return Promise.reject(new CancelledError())
    if (queue.length > 0) return Promise.resolve(queue.shift()!)
    if (closed) return Promise.resolve(null)
    return new Promise<string | null>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        if (timer) clearTimeout(timer)
      }
      waiting = (line) => {
        cleanup()
        resolve(line)
      }
      rejectWaiting = (err) => {
        cleanup()
        reject(err)
      }
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          if (waiting) {
            waiting = null
            rejectWaiting = null
            resolve(null)
          }
        }, timeoutMs)
      }
    })
  }

  try {
    return await readWindowsTokenInput(nextLine, readClipboard, pasteSettleMs)
  } finally {
    rl.close()
  }
}

export interface TerminalDeps {
  platform?: NodeJS.Platform
  runInteractive: (cmd: string[], args: string[]) => Promise<void>
  readClipboard?: () => string
  readWindowsInput?: () => Promise<{ output: string; fromClipboard: boolean }>
  spawnScript?: typeof spawn
  onChildStart?: (child: ReturnType<typeof spawn>) => void
  onChildEnd?: (child: ReturnType<typeof spawn>) => void
}

export interface TerminalResult {
  output: string
  fromClipboard: boolean
}

/**
 * Runs it in a terminal of its own (its sign-in screen needs one), showing
 * everything here, and returns what it printed.
 *
 * On macOS and Linux this uses `script` to capture PTY output directly; on
 * Windows it runs the command interactively with stdout redirected to stderr
 * (so `lunal-cli login claude | ...` stays clean) and reads the copied or
 * pasted token.
 */
export const runClaudeInTerminal = async ([command, ...pre]: string[], args: string[], deps: TerminalDeps): Promise<TerminalResult> => {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32') {
    await deps.runInteractive([command!, ...pre], args)
    if (deps.readWindowsInput) {
      return deps.readWindowsInput()
    }
    return promptWindowsToken({ readClipboard: deps.readClipboard })
  }

  const spawnFn = deps.spawnScript ?? spawn
  return new Promise<TerminalResult>((resolve, reject) => {
    const full = [command!, ...pre, ...args]
    const quoted = full.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ')
    const [bin, scriptArgs] =
      platform === 'darwin' ? ['script', ['-q', '/dev/null', ...full]] : ['script', ['-q', '-e', '-c', quoted, '/dev/null']]
    const child = spawnFn(bin, scriptArgs as string[], { stdio: ['inherit', 'pipe', 'inherit'] })
    deps.onChildStart?.(child)
    let output = ''
    let settled = false

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      deps.onChildEnd?.(child)
      fn()
    }

    child.stdout!.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk)
      output += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      finish(() => reject(err))
    })
    child.on('close', (code) => {
      finish(() => (code === 0 ? resolve({ output, fromClipboard: false }) : reject(new Error(`Sign-in didn’t finish (exit ${code}).`))))
    })
  })
}
