import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** This CLI's version. package.json is two folders up from both src/worker and dist/worker. */
export const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version

/** What this machine is paired with. */
export interface WorkerConfig {
  /** Core's address, without a trailing slash. */
  url: string
  machineId: string
  token: string
  /** The Docker it runs containers in (Docker.engineId). */
  dockerId: string
}

export const workerDir = (home: string) => join(home, '.lunal', 'worker')
const file = (dir: string) => join(dir, 'config.json')

/** The worker's folder, which only this user can open. */
export const makeDir = async (dir: string) => {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
}

/** Null when this machine isn't paired. */
export const readConfig = async (dir: string): Promise<WorkerConfig | null> => {
  const text = await readFile(file(dir), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (text === null) return null
  try {
    const { url, machineId, token, dockerId = '' } = JSON.parse(text) as Partial<WorkerConfig>
    if (typeof url === 'string' && typeof machineId === 'string' && typeof token === 'string') return { url, machineId, token, dockerId }
  } catch {
    // Damaged: as good as none.
  }
  return null
}

export const writeConfig = async (dir: string, config: WorkerConfig) => {
  const next = `${file(dir)}.next`
  await writeFile(next, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  await rename(next, file(dir))
}
