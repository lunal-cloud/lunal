import { desktopPassword, signDesktopTicket, verifyDesktopTicket } from '../lib/crypto.js'

/*
 * Who may reach a sandbox's desktop. The desktop server (KasmVNC) serves its
 * own viewer and stream on DESKTOP_PORT, behind a password. Browsers reach it
 * through the preview gateway, on the sandbox's own origin, under a path that
 * carries a ticket from our API: /_desktop/<ticket>/… The gateway checks the
 * ticket, strips the prefix and adds the password, which never leaves the server.
 */

/** The port the desktop server listens on. Fixed, so providers that open ports at creation can open it up front. */
export const DESKTOP_PORT = 47900
export const DESKTOP_USER = 'lunal'
/** How long a desktop link works, reconnects included. Starting the desktop again hands out a new one. */
export const LINK_TTL_MS = 12 * 60 * 60_000
/** Under a desktop's link: not the desktop's, but the daemon's echo, to time the way through here (DAEMON_ECHO_PATH). */
export const ECHO_PATH = '/echo'
const PREFIX = /^\/_desktop\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)(\/[^?#]*)?(\?.*)?$/

/** The header the desktop server lets in. */
export const desktopAuthorization = (sandboxId: string) =>
  `Basic ${Buffer.from(`${DESKTOP_USER}:${desktopPassword(sandboxId)}`).toString('base64')}`

/** The path prefix a desktop link starts with: /_desktop/<ticket> */
export const desktopLinkPrefix = (userId: string, sandboxId: string) => `/_desktop/${signDesktopTicket({ userId, sandboxId }, LINK_TTL_MS)}`

/**
 * For a request to a sandbox's desktop port: the path to forward and the
 * credentials to add, or null if it doesn't carry a valid ticket for that sandbox.
 */
export const authorizeDesktopRequest = (sandboxId: string, url: string | undefined) => {
  const match = PREFIX.exec(url ?? '')
  if (!match) return null
  const claims = verifyDesktopTicket(match[1]!)
  if (!claims || claims.sandboxId !== sandboxId) return null
  return { path: `${match[2] ?? '/'}${match[3] ?? ''}`, authorization: desktopAuthorization(sandboxId) }
}
