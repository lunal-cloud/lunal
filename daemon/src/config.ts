import { DAEMON_PATH } from '@lunal/shared'
import pkg from '../package.json' with { type: 'json' }

export const VERSION: string = pkg.version

/** The program's argument that makes it the terminals' shells (shell-host.ts). */
export const SHELLS_ARG = 'lunal-shells-1'

export interface Config {
  /** core's WebSocket endpoint for daemons. */
  url: string
  token: string
  /** The port browsers can reach its shells on straight, if it serves them (direct.ts). */
  terminalPort?: number
}

/**
 * Reads the config core starts the daemon with:
 *
 *   LUNAL_URL    core's base URL (http, https, ws or wss)
 *   LUNAL_TOKEN  this sandbox's daemon token
 *
 * The token is removed from the environment once read, so nothing the
 * daemon starts (agents, shells) inherits it.
 */
export const loadConfig = (env: Record<string, string | undefined> = process.env): Config => {
  const base = env.LUNAL_URL?.trim()
  const token = env.LUNAL_TOKEN?.trim()
  delete env.LUNAL_TOKEN
  if (!base) throw new Error('LUNAL_URL is not set.')
  if (!token) throw new Error('LUNAL_TOKEN is not set.')

  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new Error(`LUNAL_URL is not a valid URL: ${base}`)
  }
  const protocols: Record<string, string> = { 'http:': 'ws:', 'https:': 'wss:', 'ws:': 'ws:', 'wss:': 'wss:' }
  const protocol = protocols[url.protocol]
  if (!protocol) throw new Error(`LUNAL_URL must be http(s) or ws(s): ${base}`)
  url.protocol = protocol
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${DAEMON_PATH}`
  url.search = ''
  url.hash = ''
  return { url: url.toString(), token }
}
