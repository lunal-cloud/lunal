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

const askNpm = { prefix: null, dynamic: true }

const simplePath = (value: string, env: Env) => {
  if (value !== value.trim() || /[$#;'"\r\n]/.test(value)) return null
  const path = npmPath(value, env)
  return isAbsolute(path) ? path : null
}

/** Only shortcut plain paths. npm folds environment keys in iteration order and
 * parses npmrc as INI, including interpolation, sections and quoted keys. */
export const configuredNpmPrefix = async (env: Env) => {
  for (const [key, value] of Object.entries(env)) {
    if (!value || !/^npm_config_(prefix|userconfig|globalconfig)$/i.test(key)) continue
    const lower = key.toLowerCase()
    const upper = key.toUpperCase()
    if (key !== lower && key !== upper) return askNpm
    if (env[lower] && env[upper] && env[lower] !== env[upper]) return askNpm
    if (!simplePath(value, env)) return askNpm
  }

  let prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX
  for (const file of [userConfig(env), globalConfig(env)]) {
    if (prefix) break
    if (!file) continue
    const contents = await readFile(file, 'utf8').catch((error) => (error.code === 'ENOENT' ? '' : null))
    if (contents === null) return askNpm
    for (const line of contents.split(/\r?\n/)) {
      if (/^\s*([#;]|$)/.test(line)) continue
      const match = /^\s*prefix\s*=\s*(.*?)\s*$/.exec(line)
      if (!match || !simplePath(match[1]!, env)) return askNpm
      prefix = match[1]
    }
  }
  return { prefix: prefix ? npmPath(prefix, env) : null, dynamic: false }
}
