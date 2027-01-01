#!/usr/bin/env node
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import crossSpawn from 'cross-spawn'

/*
 * `lunal-cli login <agent>`: signs a coding agent in with your own plan and
 * prints the login for you to paste into Lunal.
 *
 * Each login is a new one, made in a throwaway folder by the agent's own
 * sign-in, and deleted once printed: the agent on this machine stays signed
 * in as it was, and the two never sign each other out. Nothing is sent
 * anywhere; this only prints.
 */

interface Agent {
  name: string
  /** The plan it signs in with. */
  plan: string
  /** Signs in and returns the login to paste. */
  login(options: { device: boolean }): Promise<string>
}

const AGENTS: Record<string, Agent> = {
  claude: {
    name: 'Claude Code',
    plan: 'Claude subscription',
    // Claude Code's own long-lived token (about a year): read from what `claude setup-token` prints.
    login: async () => {
      const output = await runInTerminal(tool('claude', '@anthropic-ai/claude-code'), ['setup-token'])
      const token = claudeToken(output)
      if (!token) throw new Error('Claude Code didn’t print a token. Sign in with your Claude subscription when it asks.')
      return token
    },
  },
  codex: {
    name: 'Codex',
    plan: 'ChatGPT plan',
    login: async ({ device }) =>
      withTempDir(async (home) => {
        const args = ['login', '-c', 'cli_auth_credentials_store="file"', ...(device ? ['--device-auth'] : [])]
        await run(tool('codex', '@openai/codex'), args, { CODEX_HOME: home })
        const auth = await readFile(join(home, 'auth.json'), 'utf8').catch(() => {
          throw new Error('Codex didn’t save a login. Sign in with ChatGPT when it asks.')
        })
        const parsed = JSON.parse(auth) as { tokens?: { refresh_token?: string; account_id?: string } }
        if (!parsed.tokens?.refresh_token || !parsed.tokens.account_id)
          throw new Error('That isn’t a ChatGPT login (an API key, maybe). Sign in with ChatGPT.')
        return JSON.stringify(parsed)
      }),
  },
  gemini: {
    name: 'Gemini',
    plan: 'Google account',
    login: () =>
      withTempDir(async (home) => {
        // Gemini signs in on its first prompt; it's stopped as soon as the login is saved, before the prompt runs.
        const file = join(home, '.gemini', 'oauth_creds.json')
        const env = { GEMINI_CLI_HOME: home, GOOGLE_GENAI_USE_GCA: 'true', GEMINI_CLI_TRUST_WORKSPACE: 'true' }
        await run(tool('gemini', '@google/gemini-cli'), ['--skip-trust', '-p', 'Reply with OK.'], env, {
          cwd: home,
          until: () => hasLogin(file, 'refresh_token'),
        })
        const creds = await readJson(file, 'Gemini didn’t save a login. Sign in with Google when it asks.')
        if (typeof creds.refresh_token !== 'string') throw new Error('Gemini’s login has no refresh token. Try again.')
        return JSON.stringify(creds)
      }),
  },
  opencode: {
    name: 'OpenCode',
    plan: 'ChatGPT or GitHub Copilot plan',
    login: ({ device }) =>
      withTempDir(async (home) => {
        const plan = await choose('Sign OpenCode in with', [
          ['openai', 'ChatGPT plan'],
          ['github-copilot', 'GitHub Copilot plan'],
        ])
        const [command, ...pre] = tool('opencode', 'opencode-ai')
        const env = { XDG_DATA_HOME: home }
        const version = crossSpawn.sync(command!, [...pre, '--version'], { env: { ...process.env, ...env }, encoding: 'utf8' })
        // "opencode v2.7.0"; version 1 (still what the opencode-ai package installs) prints just "1.19.6".
        if (Number(/(\d+)\.\d+\.\d+/.exec(version.stdout ?? '')?.[1]) >= 2) return opencodeV2Login([command!, ...pre], plan, device, home)
        const method = plan === 'openai' ? ['-m', device ? 'ChatGPT Pro/Plus (headless)' : 'ChatGPT Pro/Plus (browser)'] : []
        await run([command!, ...pre], ['auth', 'login', '-p', plan, ...method], env)
        const auth = await readJson(join(home, 'opencode', 'auth.json'), 'OpenCode didn’t save a login. Sign in when it asks.')
        const entry = auth[plan] as { type?: string } | undefined
        if (entry?.type !== 'oauth') throw new Error('That isn’t a plan sign-in (an API key, maybe). Pick the plan when OpenCode asks.')
        return JSON.stringify({ [plan]: entry })
      }),
  },
  pi: {
    name: 'Pi',
    plan: 'ChatGPT or GitHub Copilot plan',
    login: () =>
      withTempDir(async (home) => {
        // Pi signs in from its own screen: it's stopped as soon as a plan login is saved.
        const file = join(home, 'auth.json')
        const plans = ['openai-codex', 'github-copilot']
        const planLogin = async () => {
          const auth = await readJson(file, '').catch(() => ({}) as Record<string, unknown>)
          return Object.entries(auth).filter(
            ([provider, entry]) => plans.includes(provider) && (entry as { type?: string } | null)?.type === 'oauth',
          )
        }
        say('Pi opens next. Type /login and pick ChatGPT Plus/Pro (Codex) or GitHub Copilot; it closes once you’re signed in.\n')
        await run(
          tool('pi', '@mariozechner/pi-coding-agent'),
          [],
          { PI_CODING_AGENT_DIR: home },
          { cwd: home, until: async () => (await planLogin()).length > 0 },
        )
        const signedIn = await planLogin()
        if (!signedIn.length) throw new Error('Pi didn’t save a ChatGPT or GitHub Copilot login. Type /login in Pi and pick one.')
        return JSON.stringify(Object.fromEntries(signedIn))
      }),
  },
  kimi: {
    name: 'Kimi Code',
    plan: 'Kimi membership',
    login: () =>
      withTempDir(async (home) => {
        // Its sign-in keeps the token, the device id it's bound to and its config in its home: all three go.
        const env = { KIMI_CODE_HOME: home }
        await run(kimiCode(), ['login'], env)
        const token = await readJson(
          join(home, 'credentials', 'kimi-code.json'),
          'Kimi didn’t save a login. Sign in with your Kimi account when it asks.',
        )
        if (typeof token.refresh_token !== 'string') throw new Error('Kimi’s login has no refresh token. Try again.')
        const deviceId = (await readFile(join(home, 'device_id'), 'utf8').catch(() => '')).trim()
        const config = await readFile(join(home, 'config.toml'), 'utf8').catch(() => '')
        if (!deviceId || !config) throw new Error('Kimi’s login is missing its device id or config. Try again.')
        return JSON.stringify({ 'kimi-code': token, device_id: deviceId, config_toml: config })
      }),
  },
  copilot: {
    name: 'GitHub Copilot',
    plan: 'GitHub account',
    login: () =>
      withTempDir(async (home) => {
        // A GitHub CLI sign-in of its own (its token doesn't expire); Copilot takes it like its own.
        if (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['gh'], { stdio: 'ignore' }).status !== 0) {
          throw new Error('This needs the GitHub CLI: install it from https://cli.github.com and run this again.')
        }
        const env = { GH_CONFIG_DIR: home }
        await run(
          ['gh'],
          ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'ssh', '--skip-ssh-key', '--insecure-storage'],
          env,
        )
        const token = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
          env: { ...process.env, ...env },
          encoding: 'utf8',
        }).stdout.trim()
        if (!token.startsWith('gho_')) throw new Error('GitHub didn’t give a sign-in token. Try again.')
        return token
      }),
  },
}

const USAGE = `Usage: lunal-cli login <agent> [--device] [--no-copy]

Signs the agent in with your own plan and prints the login to paste into Lunal.

Agents:
${Object.entries(AGENTS)
  .map(([id, agent]) => `  ${id.padEnd(10)}${agent.name}, with your ${agent.plan}`)
  .join('\n')}

Options:
  --device    Sign in with a code instead of a browser on this machine
  --no-copy   Print only, don't copy to the clipboard`

/** Messages go to stderr, so stdout holds only the login. */
const say = (text: string) => process.stderr.write(`${text}\n`)

/** The agent's command when it's installed, otherwise its npm package through npx. */
const tool = (command: string, pkg: string): string[] => {
  const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], { stdio: 'ignore' })
  return found.status === 0 ? [command] : ['npx', '--yes', pkg]
}

/** Kimi Code (version 2 and up): the `kimi` here unless it's the retired kimi-cli. */
const kimiCode = () => {
  const version = spawnSync('kimi', ['--version'], { encoding: 'utf8' })
  return version.status === 0 && /^([2-9]|[1-9]\d)/.test(version.stdout.trim()) ? ['kimi'] : ['npx', '--yes', '@moonshot-ai/kimi-code']
}

/**
 * OpenCode 2 and up: signs in and returns the login as version 1's auth.json,
 * which is what Lunal's sandboxes run. It keeps logins in a database, so it's
 * read with `auth export`. `--standalone`: without it the background service
 * signs in, and the login lands in this machine's own OpenCode.
 */
const opencodeV2Login = async (opencode: string[], plan: string, device: boolean, home: string) => {
  const env = { XDG_DATA_HOME: home, XDG_STATE_HOME: join(home, 'state'), OPENCODE_DB: join(home, 'opencode.db') }
  const method = plan === 'openai' ? (device ? 'chatgpt-headless' : 'chatgpt-browser') : 'device'
  await run(opencode, ['auth', 'login', plan, '--method', method, '--standalone'], env)
  const [command, ...pre] = opencode
  const exported = crossSpawn.sync(command!, [...pre, 'auth', 'export', plan, '--standalone'], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (exported.status !== 0) throw new Error('OpenCode didn’t give its login. Try again.')
  const credentials = JSON.parse(exported.stdout) as {
    value: { type: string; refresh: string; access: string; expires: number; metadata?: { accountID?: string; enterpriseUrl?: string } }
  }[]
  const login = credentials.find(({ value }) => value.type === 'oauth')?.value
  if (!login) throw new Error('OpenCode didn’t save a login. Sign in when it asks.')
  const { type, refresh, access, expires, metadata } = login
  // Left out of the JSON when undefined.
  const entry = { type, refresh, access, expires, accountId: metadata?.accountID, enterpriseUrl: metadata?.enterpriseUrl }
  return JSON.stringify({ [plan]: entry })
}

const isStopped = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

const killTree = (child: ChildProcess, signal: NodeJS.Signals) => {
  if (process.platform === 'win32' && child.pid !== undefined) {
    const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    if (result.status === 0 && !result.error) return
  }
  child.kill(signal)
}

const waitForClose = (child: ChildProcess): Promise<void> => {
  if (isStopped(child) && !child.stdout?.readable && !child.stdin?.writable) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      child.off('close', done)
      resolve()
    }
    child.once('close', done)
  })
}

const stopChild = async (child: ChildProcess | null): Promise<void> => {
  if (!child || isStopped(child)) return
  killTree(child, 'SIGTERM')
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const closed = waitForClose(child).finally(() => {
    if (killTimer) clearTimeout(killTimer)
  })
  const timedOut = new Promise<void>((resolve) => {
    killTimer = setTimeout(() => {
      if (!isStopped(child)) {
        killTree(child, 'SIGKILL')
      }
      resolve()
    }, 2000)
    killTimer.unref?.()
  })
  await Promise.race([closed, timedOut])
  await closed
}

/** The agent's sign-in running now, stopped with this CLI. */
let running: ChildProcess | null = null

/** Set when interrupted by a signal or prompt abort so cleanup and exit code stay authoritative. */
let interrupted = false
let exitCodeForSignal = 130
let onInterruptCleanup: (() => Promise<void> | void) | null = null
const isSignalInterrupt = (_code: number | null, signal: NodeJS.Signals | null) =>
  interrupted || signal === 'SIGINT' || signal === 'SIGTERM'

// Stopped: the agent first, so it can't write to the folder after it's gone.
const triggerInterrupt = (signal?: NodeJS.Signals | null) => {
  if (interrupted) return
  interrupted = true
  exitCodeForSignal = signal === 'SIGTERM' ? 143 : 130
  const cleanup = onInterruptCleanup
  void (async () => {
    try {
      await stopChild(running)
      await cleanup?.()
    } finally {
      process.exit(exitCodeForSignal)
    }
  })()
}

/**
 * Runs it in this terminal (its sign-in talks to you), failing on a non-zero
 * exit. With `until`, it's stopped as soon as that holds: the login is saved.
 */
const run = (
  [command, ...pre]: string[],
  args: string[],
  env: Record<string, string>,
  options: { cwd?: string; until?: () => Promise<boolean> } = {},
) =>
  new Promise<void>((resolve, reject) => {
    const child = crossSpawn(command!, [...pre, ...args], {
      stdio: 'inherit',
      env: { ...process.env, ...env },
      cwd: options.cwd,
    })
    running = child
    let settled = false
    let stopping = false
    let checkingUntil = false
    let watch: ReturnType<typeof setInterval> | null = null

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (watch) clearInterval(watch)
      if (running === child) running = null
      fn()
    }

    if (options.until) {
      watch = setInterval(() => {
        if (checkingUntil || stopping || settled || interrupted) return
        checkingUntil = true
        void options.until!()
          .then(async (ready) => {
            if (!ready || stopping || settled || interrupted) return
            stopping = true
            if (watch) {
              clearInterval(watch)
              watch = null
            }
            await stopChild(child)
            if (interrupted) return
            finish(resolve)
          })
          .catch(() => {
            // Ignore transient read/parse errors while polling for the login file.
          })
          .finally(() => {
            checkingUntil = false
          })
      }, 500)
    }

    child.on('error', (err: Error) => {
      if (interrupted) {
        finish(() => {})
        return
      }
      finish(() => reject(err))
    })

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (stopping && !interrupted) {
        finish(resolve)
        return
      }
      if (isSignalInterrupt(code, signal)) {
        finish(() => {})
        triggerInterrupt(signal === 'SIGTERM' || code === 143 ? 'SIGTERM' : signal)
        return
      }
      finish(() => (code === 0 ? resolve() : reject(new Error(`Sign-in didn’t finish (exit ${code}).`))))
    })
  })

/**
 * Runs it in a terminal of its own (its sign-in screen needs one), showing
 * everything here, and returns what it printed. Through `script`, which every
 * macOS and Linux has.
 */
const runInTerminal = ([command, ...pre]: string[], args: string[]) =>
  new Promise<string>((resolve, reject) => {
    if (process.platform === 'win32') {
      return reject(new Error(`On Windows, run \`${[command, ...pre, ...args].join(' ')}\` yourself and paste the token it prints.`))
    }
    const full = [command!, ...pre, ...args]
    const quoted = full.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ')
    const [bin, scriptArgs] =
      process.platform === 'darwin' ? ['script', ['-q', '/dev/null', ...full]] : ['script', ['-q', '-e', '-c', quoted, '/dev/null']]
    const child = spawn(bin, scriptArgs as string[], { stdio: ['inherit', 'pipe', 'inherit'] })
    running = child
    let output = ''
    let settled = false

    const onSigint = () => triggerInterrupt('SIGINT')
    const onSigterm = () => triggerInterrupt('SIGTERM')
    process.on('SIGINT', onSigint)
    process.on('SIGTERM', onSigterm)

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      process.off('SIGINT', onSigint)
      process.off('SIGTERM', onSigterm)
      if (running === child) running = null
      fn()
    }

    child.stdout!.on('data', (chunk: Buffer) => {
      if (interrupted) return
      process.stderr.write(chunk)
      output += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      if (interrupted) {
        finish(() => {})
        return
      }
      finish(() => reject(err))
    })
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (isSignalInterrupt(code, signal)) {
        finish(() => {})
        triggerInterrupt(signal === 'SIGTERM' || code === 143 ? 'SIGTERM' : signal)
        return
      }
      finish(() => (code === 0 ? resolve(output) : reject(new Error(`Sign-in didn’t finish (exit ${code}).`))))
    })
  })

/** The token in what `claude setup-token` printed: its screen's colors and line wraps taken out. */
const claudeToken = (output: string) => {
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

const readJson = async (file: string, missing: string) => {
  const text = await readFile(file, 'utf8').catch(() => {
    throw new Error(missing)
  })
  return JSON.parse(text) as Record<string, unknown>
}

/** The login file is there, with the field a working login has. */
const hasLogin = async (file: string, field: string) => {
  try {
    return typeof (JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>)[field] === 'string'
  } catch {
    return false
  }
}

/** Asks which of a few to use, by number. */
const choose = async (question: string, options: [value: string, label: string][]) => {
  const prompt = createInterface({ input: process.stdin, output: process.stderr })
  try {
    say(`${question}:`)
    options.forEach(([, label], index) => say(`  ${index + 1}. ${label}`))
    for (;;) {
      const answer = Number((await prompt.question('Number: ')).trim())
      if (options[answer - 1]) return options[answer - 1]![0]
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      triggerInterrupt('SIGINT')
      return new Promise<never>(() => {})
    }
    throw err
  } finally {
    prompt.close()
  }
}

/** A folder only this run uses, removed afterwards whatever happens. */
const withTempDir = async <T>(use: (dir: string) => Promise<T>) => {
  const dir = await mkdtemp(join(tmpdir(), 'lunal-login-'))
  const cleanUp = () => rm(dir, { recursive: true, force: true })
  const prevCleanup = onInterruptCleanup
  onInterruptCleanup = async () => {
    await prevCleanup?.()
    await cleanUp()
  }
  const onSigint = () => triggerInterrupt('SIGINT')
  const onSigterm = () => triggerInterrupt('SIGTERM')
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  try {
    return await use(dir)
  } finally {
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
    onInterruptCleanup = prevCleanup
    if (!interrupted) {
      await stopChild(running)
      await cleanUp()
    }
  }
}

/** Best effort: the login is printed either way. */
const copy = (text: string) => {
  const tries: [string, string[]][] =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : process.platform === 'win32'
        ? [['clip', []]]
        : [
            ['wl-copy', []],
            ['xclip', ['-selection', 'clipboard']],
            ['xsel', ['--clipboard', '--input']],
          ]
  return tries.some(([command, args]) => spawnSync(command, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] }).status === 0)
}

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      device: { type: 'boolean', default: false },
      'no-copy': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, agentId] = positionals
  if (values.help || command !== 'login' || !agentId) {
    say(USAGE)
    process.exit(values.help ? 0 : 1)
  }
  const agent = AGENTS[agentId.toLowerCase()]
  if (!agent) {
    say(`Lunal can’t sign in "${agentId}" yet.\n\n${USAGE}`)
    process.exit(1)
  }

  say(
    `Signing ${agent.name} in with your ${agent.plan}. This makes a new login just for Lunal: ${agent.name} on this machine stays as it is.\n`,
  )
  const login = await agent.login({ device: values.device })
  if (interrupted) return
  const copied = !values['no-copy'] && copy(login)
  // Piped (lunal-cli login claude | …): just the login on stdout, nothing around it.
  if (!process.stdout.isTTY) {
    say(
      `\nYour ${agent.name} login${copied ? ' (copied to your clipboard)' : ''}. Paste it into Lunal, and keep it private: it signs in to your plan.`,
    )
    process.stdout.write(`${login}\n`)
    return
  }
  say('')
  say(
    copied
      ? `${paint('32;1', '✓')} ${paint('1', `Your ${agent.name} login is copied to your clipboard.`)} Paste it into Lunal.\n  ${paint('2', 'Or copy it from below ↓')}`
      : `${paint('1', `Copy your ${agent.name} login from below ↓`)} and paste it into Lunal.`,
  )
  // On its own, with room above and below, so it's clear what to copy (and nothing else gets selected with it).
  process.stdout.write(`\n${paint('32', login)}\n\n`)
  say(paint('2', 'Keep it private: it signs in to your plan.'))
}

/** Colored text when the terminal shows color (not with NO_COLOR). */
const paint = (code: string, text: string) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text)

main().catch((error: unknown) => {
  if (interrupted) return
  say(`\n${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
