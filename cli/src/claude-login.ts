import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'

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
  return /^sk-ant-oat\d*-[\w-]{80,}/.exec(end < 0 ? joined : joined.slice(0, end))?.[0] ?? null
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
 * Prompts on stderr: if the user presses Enter with an empty line, reads from
 * the clipboard; if they paste text, reads lines until a blank line or
 * "Store this token" and joins them so wrapped tokens stay intact.
 */
export const readWindowsTokenInput = async (
  readLine: () => Promise<string | null>,
  readClipboard: () => string = readWindowsClipboard,
): Promise<{ output: string; fromClipboard: boolean }> => {
  const first = await readLine()
  if (first === null || first.trim() === '') {
    return { output: readClipboard(), fromClipboard: true }
  }
  const lines = [first]
  if (!/Store\s*this\s*token/i.test(first)) {
    for (;;) {
      const next = await readLine()
      if (next === null || next.trim() === '') break
      lines.push(next)
      if (/Store\s*this\s*token/i.test(next)) break
    }
  }
  return { output: lines.join('\n'), fromClipboard: false }
}

/** Prompts on stderr using readline, supporting multi-line paste or Enter-to-read-clipboard. */
const promptWindowsToken = async (readClipboard: () => string): Promise<{ output: string; fromClipboard: boolean }> => {
  process.stderr.write('\nCopy the token Claude Code printed above, then press Enter (or paste it here): ')
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const queue: string[] = []
  let closed = false
  let waiting: ((line: string | null) => void) | null = null

  rl.on('line', (line) => {
    if (waiting) {
      const resolve = waiting
      waiting = null
      resolve(line)
    } else {
      queue.push(line)
    }
  })
  rl.once('close', () => {
    closed = true
    if (waiting) {
      const resolve = waiting
      waiting = null
      resolve(null)
    }
  })

  const nextLine = () => {
    if (queue.length > 0) return Promise.resolve(queue.shift()!)
    if (closed) return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      waiting = resolve
    })
  }

  try {
    return await readWindowsTokenInput(nextLine, readClipboard)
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
    return promptWindowsToken(deps.readClipboard ?? readWindowsClipboard)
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
