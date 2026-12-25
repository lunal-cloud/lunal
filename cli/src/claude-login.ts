import { spawn } from 'node:child_process'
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
  return /^sk-ant-oat\d*-[\w-]{20,}/.exec(end < 0 ? joined : joined.slice(0, end))?.[0] ?? null
}

/** Prompts on stderr for a single trimmed line from stdin. */
const askLine = async (question: string): Promise<string> => {
  const prompt = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return (await prompt.question(question)).trim()
  } finally {
    prompt.close()
  }
}

export interface TerminalDeps {
  platform?: NodeJS.Platform
  runInteractive: (cmd: string[], args: string[]) => Promise<void>
  promptToken?: (question: string) => Promise<string>
  spawnScript?: typeof spawn
  onChild?: (child: ReturnType<typeof spawn> | null) => void
}

/**
 * Runs it in a terminal of its own (its sign-in screen needs one), showing
 * everything here, and returns what it printed.
 *
 * On macOS and Linux this uses `script` to capture PTY output directly; on
 * Windows it runs the command interactively in the current console and prompts
 * for the printed token so `lunal-cli` can validate and copy it.
 */
export const runClaudeInTerminal = async ([command, ...pre]: string[], args: string[], deps: TerminalDeps): Promise<string> => {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32') {
    await deps.runInteractive([command!, ...pre], args)
    const promptToken = deps.promptToken ?? askLine
    return promptToken('\nPaste the token Claude Code printed above: ')
  }

  const spawnFn = deps.spawnScript ?? spawn
  return new Promise<string>((resolve, reject) => {
    const full = [command!, ...pre, ...args]
    const quoted = full.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ')
    const [bin, scriptArgs] =
      platform === 'darwin' ? ['script', ['-q', '/dev/null', ...full]] : ['script', ['-q', '-e', '-c', quoted, '/dev/null']]
    const child = spawnFn(bin, scriptArgs as string[], { stdio: ['inherit', 'pipe', 'inherit'] })
    deps.onChild?.(child)
    let output = ''
    let settled = false

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      deps.onChild?.(null)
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
      finish(() => (code === 0 ? resolve(output) : reject(new Error(`Sign-in didn’t finish (exit ${code}).`))))
    })
  })
}
