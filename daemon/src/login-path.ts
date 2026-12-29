import { readdirSync, realpathSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { forgetGlobalRoot } from './agents/sdk.ts'
import { configuredNpmPrefix, fileStamp, npmConfigKey, npmHome, npmPath } from './npm-config.ts'
import { nativePath, npmBinOf, WINDOWS } from './windows.ts'

/*
 * Agents start outside a login shell. They need its PATH plus the folders
 * where npm and pnpm install commands. Cache just this lookup. Commands
 * still run their own login profile with the requested cwd and environment.
 */

const READ_TIMEOUT_MS = 10_000
const RETRY_MS = 30_000
type NpmLookup = { tools: string[]; stamp: string; inputs: string; prefix?: string; config: NodeJS.ProcessEnv; key: string }

let stale = true
let cached: { key: string; base: string; path: string; npm?: NpmLookup; retryAt?: number } | undefined
let reading: { key: string; promise: Promise<void>; controller: AbortController } | undefined

/** A command may install a tool or edit a file sourced by a login profile. */
export const markPathStale = () => {
  stale = true
  forgetGlobalRoot()
}

const profileKey = (env: NodeJS.ProcessEnv) => {
  const home = npmHome(env)
  const files = ['/etc/profile', '/etc/profile.d']
  try {
    for (const file of readdirSync('/etc/profile.d').sort()) {
      if (file.endsWith('.sh')) files.push(join('/etc/profile.d', file))
    }
  } catch {
    // Some images only have /etc/profile.
  }
  if (home) for (const file of ['.profile', '.bash_profile', '.bash_login', '.bashrc', '.nvmrc']) files.push(join(home, file))
  const nvm = env.NVM_DIR || (home && join(home, '.nvm'))
  if (nvm) files.push(join(nvm, 'alias/default'), join(nvm, 'versions/node'))
  if (env.BASH_ENV) files.push(env.BASH_ENV)
  return [env.BASH_ENV, nvm, ...files.map(fileStamp)]
}

/** Keep the first occurrence of each directory, in order. */
const merge = (...paths: (string | undefined)[]) =>
  [...new Set(paths.flatMap((path) => path?.split(delimiter) ?? []).filter(Boolean))].join(delimiter)

// A version manager can retarget a stable shim without changing PATH. Node's
// resolved location determines npm's default prefix, even for identical binaries.
const toolStamp = (tools: string[]) => {
  try {
    return JSON.stringify(
      tools.map((tool) => {
        const target = realpathSync.native(tool)
        return [target, fileStamp(target)]
      }),
    )
  } catch {
    // An unresolved tool cannot safely identify a cached prefix.
    return ''
  }
}

const probePath = async (env: NodeJS.ProcessEnv, signal: AbortSignal, previous?: NpmLookup) => {
  signal.throwIfAborted()
  // Login profiles can print banners. Separate them from the values we need.
  const print = WINDOWS ? 'cygpath -wp "$PATH"' : 'printf "%s" "$PATH"'
  // A command invalidates PATH, but spawning npm again is expensive. Only reuse its
  // prefix when the login shell still sees the same tools and npm settings.
  const script = `
    printf '\\0'; ${print}; printf '\\0'
    # Some profiles set nounset. The npm overrides below are optional.
    set +u
    inputs=''
    node_path=''
    if npm_path=$(command -v npm); then
      node_path=$(command -v node || :)
      printf -v inputs '%q ' "$PATH" "$HOME" "$npm_path" "$node_path" "$PREFIX" \\
        "$npm_config_prefix" "$NPM_CONFIG_PREFIX" "$npm_config_userconfig" "$NPM_CONFIG_USERCONFIG" \\
        "$npm_config_globalconfig" "$NPM_CONFIG_GLOBALCONFIG"
      if [ "$inputs" = "$LUNAL_NPM_INPUTS" ] && [ -n "$LUNAL_NPM_PREFIX" ]; then
        printf '%s' "$LUNAL_NPM_PREFIX"
      elif prefix=$(npm prefix -g 2>/dev/null); then
        printf '%s' "$prefix"
      fi
    fi
    printf '\\0%s' "$inputs" "$HOME" "\${npm_config_userconfig:-$NPM_CONFIG_USERCONFIG}" \\
      "\${npm_config_globalconfig:-$NPM_CONFIG_GLOBALCONFIG}" "\${npm_config_prefix:-$NPM_CONFIG_PREFIX}" "$npm_path" "$node_path" ''`
  const proc = Bun.spawn(['bash', '-lc', script], {
    env: { ...env, LUNAL_NPM_INPUTS: previous?.inputs ?? '', LUNAL_NPM_PREFIX: previous?.prefix ?? '' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  })
  // A profile can start a background process that keeps stdout open after bash exits.
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => {
      reject(signal.reason)
      proc.kill('SIGKILL')
    }
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const output = proc.stdout.pipeThrough(new TransformStream(), { signal })
    const [text, code] = await Promise.race([Promise.all([new Response(output).text(), proc.exited]), cancelled])
    const [, path, prefix, inputs, home, user, global, override, npmPathname, nodePathname] = text.split('\0')
    if (code !== 0 || !path) return
    // A profile may point npm at files the daemon's own environment doesn't mention.
    const config = {
      HOME: home ?? env.HOME,
      USERPROFILE: env.USERPROFILE,
      npm_config_userconfig: user,
      npm_config_globalconfig: global,
      npm_config_prefix: override,
    }
    const configured = await configuredNpmPrefix(config)
    const npm = prefix?.trim() ? npmPath(prefix.trim(), config) : configured.prefix
    const local = npmHome(config)
    const tools = [npmPathname, nodePathname]
      .filter((tool): tool is string => !!tool)
      .map(nativePath)
      .filter(isAbsolute)
    return {
      npm:
        inputs === undefined
          ? undefined
          : {
              tools,
              stamp: toolStamp(tools),
              inputs,
              prefix: configured.dynamic ? undefined : prefix?.trim(),
              config,
              key: npmConfigKey(config),
            },
      path: merge(
        path.trimEnd(),
        npm && isAbsolute(npm) ? npmBinOf(npm) : undefined,
        env.PNPM_HOME && nativePath(env.PNPM_HOME),
        local && join(local, '.local/bin'),
        env.PATH,
      ),
    }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

const readPath = async (env: NodeJS.ProcessEnv, controller: AbortController, previous?: NpmLookup) => {
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS)
  try {
    const reuse = previous?.prefix && previous.stamp && previous.stamp === toolStamp(previous.tools)
    const result = await probePath(env, controller.signal, reuse ? previous : undefined)
    // The profile itself can retarget a shim. Never save the old prefix with
    // the new tool identity. Retry once without reuse under the same deadline.
    if (reuse && result?.npm?.inputs === previous.inputs && result.npm.stamp !== previous.stamp) {
      return await probePath(env, controller.signal)
    }
    return result
  } finally {
    clearTimeout(timer)
  }
}

export const withLoginPath = async () => {
  // Start from the inherited PATH on refresh so removed entries don't accumulate.
  const current = process.env.PATH ?? ''
  const base = current === cached?.path ? cached.base : current
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: base }
  const key = JSON.stringify([profileKey(env), env.PNPM_HOME, npmConfigKey(env)])
  // Bash can expand variables and commands in BASH_ENV before it reads the file.
  const dynamic = env.BASH_ENV && (!isAbsolute(env.BASH_ENV) || /[$`]/.test(env.BASH_ENV))
  if (!stale && reading?.key === key) return reading.promise
  const npm = cached?.npm
  const changed = npm && npm.key !== npmConfigKey(npm.config)
  if (!reading && !stale && !changed && cached?.key === key && current === cached.path) {
    if (cached.retryAt ? Date.now() < cached.retryAt : !dynamic) return
  }
  stale = false
  const previous = reading
  const controller = new AbortController()
  const promise: Promise<void> = readPath(env, controller, !dynamic && !changed && cached?.key === key ? npm : undefined)
    .catch(() => undefined)
    .then((result) => {
      // A second start may have seen newer settings. Its PATH is the one both callers need.
      if (reading?.promise !== promise) return reading?.promise
      // Leave a working PATH in place if the refresh failed. A command can fix
      // the profile, in which case markPathStale bypasses the retry window.
      if (result) process.env.PATH = result.path
      cached = result ? { key, base, ...result } : { key, base, path: current, retryAt: Date.now() + RETRY_MS }
    })
    .finally(() => {
      if (reading?.promise === promise) reading = undefined
    })
  reading = { key, promise, controller }
  previous?.controller.abort()
  return promise
}
