import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { nativePath } from './windows.ts'

type Env = Record<string, string | undefined>

/** Include replacements and same-size edits as well as file creation and removal. */
export const fileStamp = (path: string) => {
  try {
    const info = statSync(path)
    return [info.ino, info.mtimeMs, info.ctimeMs, info.size]
  } catch {
    return null
  }
}

export const npmHome = (env: Env) => {
  const home = env.HOME || env.USERPROFILE
  return home && nativePath(home)
}

/** npm accepts ~/ paths, and Git Bash can report a drive as /c/... on Windows. */
export const npmPath = (path: string, env: Env) => {
  const home = npmHome(env)
  if (home && /^~[\\/]/.test(path)) return join(home, path.slice(2))
  return nativePath(path)
}

const userConfig = (env: Env) => {
  const file = env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG
  const home = npmHome(env)
  return file ? npmPath(file, env) : home && join(home, '.npmrc')
}
const globalConfig = (env: Env) => {
  const file = env.npm_config_globalconfig || env.NPM_CONFIG_GLOBALCONFIG
  return file && npmPath(file, env)
}

/** Only inputs that affect npm's global install location belong in the cache key. */
export const npmConfigKey = (env: Env) => {
  const user = userConfig(env)
  const global = globalConfig(env)
  return JSON.stringify([
    npmHome(env),
    env.PATH,
    env.PREFIX,
    env.npm_config_prefix,
    env.NPM_CONFIG_PREFIX,
    user,
    user && fileStamp(user),
    global,
    global && fileStamp(global),
  ])
}

/** Take the shortcut only for a simple, absolute prefix. Let npm evaluate more complex config. */
export const configuredNpmPrefix = async (env: Env) => {
  let prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX
  // A user prefix wins over the global one. Either file can interpolate an agent's environment.
  for (const file of [userConfig(env), globalConfig(env)]) {
    if (prefix) break
    if (!file) continue
    const contents = await readFile(file, 'utf8').catch(() => '')
    for (const line of contents.split(/\r?\n/)) {
      const match = /^\s*prefix\s*=\s*(.*?)\s*$/i.exec(line)
      if (match) prefix = match[1]!.replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  if (!prefix || /[$#;]/.test(prefix)) return { prefix: null, dynamic: !!prefix?.includes('$') }
  prefix = npmPath(prefix, env)
  return { prefix: isAbsolute(prefix) ? prefix : null, dynamic: false }
}
