import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { configuredNpmPrefix, npmConfigKey, npmPath } from '../npm-config.ts'
import { commandLine, nativePath, npmRoot } from '../windows.ts'

/*
 * Agents that run from an SDK installed in the sandbox with npm (Cursor, Pi).
 * Core puts each update in a folder of its own (LUNAL_SDK_ROOT), as a module
 * that's loaded can't be replaced: chats started on it get the new one, those
 * still running keep the one they have.
 */

const execFileAsync = promisify(execFile)
const loaded = new Map<string, Promise<unknown>>()
let globalRoot: { key: string; promise: Promise<string> } | undefined

// Pi publishes provider settings to process.env. Capture the daemon environment
// before the first SDK request writes there, after loadConfig removes the token.
// Only PATH is refreshed by the daemon between requests.
let inherited: NodeJS.ProcessEnv | undefined
export const loginEnvironment = (path: string | undefined) => ({ ...(inherited ?? process.env), PATH: path })

export const sdkEnvironment = (overrides: Record<string, string>) => {
  inherited ??= { ...process.env }
  return { ...loginEnvironment(process.env.PATH), ...overrides }
}

/** A command can replace npm or move globally installed packages without changing the daemon's environment. */
export const forgetGlobalRoot = () => {
  globalRoot = undefined
}

const readGlobalRoot = async (env: Record<string, string | undefined>) => {
  const [file, ...args] = commandLine(['npm', 'root', '-g'], env.PATH)
  const { stdout } = await execFileAsync(file!, args, { env, encoding: 'utf8', timeout: 10_000 })
  const root = npmPath(stdout.trim(), env)
  return isAbsolute(root) ? root : ''
}

const resolveGlobalRoot = async (env: Record<string, string | undefined>, path: string) => {
  const { prefix, dynamic } = await configuredNpmPrefix(env)
  if (prefix) return npmRoot(join(prefix, 'lib', 'node_modules'))
  // Let npm evaluate complex settings separately for each agent.
  if (dynamic) return readGlobalRoot(env).catch(() => '')
  // A wrapper can select Node using any agent variable. Compare the full
  // environment without retaining its values in the root cache.
  const key = createHash('sha256').update(JSON.stringify(env)).update(npmConfigKey(env)).digest('hex')
  const cached = globalRoot
  if (cached?.key === key) {
    const root = await cached.promise
    if (!root || existsSync(join(root, path))) return root
    // A missing package can mean npm moved. Share a single retry between waiters.
    if (globalRoot !== cached && globalRoot?.key === key) return globalRoot.promise
  }
  const promise = readGlobalRoot(env)
    .catch(() => '')
    .then((root) => {
      if (!root && globalRoot?.promise === promise) globalRoot = undefined
      return root
    })
  globalRoot = { key, promise }
  return promise
}

export const loadSdk = async <Sdk>(env: Record<string, string | undefined>, path: string, missing: string): Promise<Sdk> => {
  const updated = env.LUNAL_SDK_ROOT && join(npmRoot(nativePath(env.LUNAL_SDK_ROOT)), path)
  let entry = updated && existsSync(updated) ? updated : ''
  if (!entry) {
    const root = await resolveGlobalRoot(env, path)
    entry = root && join(root, path)
    if (!entry || !existsSync(entry)) throw new Error(missing)
  }
  let sdk = loaded.get(entry)
  if (!sdk) {
    sdk = import(pathToFileURL(entry).href)
    loaded.set(entry, sdk)
    // Tried again next time.
    sdk.catch(() => loaded.delete(entry))
  }
  return (await sdk) as Sdk
}
