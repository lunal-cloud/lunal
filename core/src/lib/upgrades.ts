import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

/** Takes a WebSocket upgrade, or returns false when it's for another route. */
export type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean

const refuse = (socket: Duplex, status: string) => {
  if (socket.destroyed) return
  socket.write(`HTTP/1.1 ${status}\r\n\r\n`)
  socket.destroy()
}

/**
 * The server's 'upgrade' listener: offers each upgrade to the handlers in
 * turn. Nothing above it catches what a handler throws, and anyone can send an
 * upgrade, so one that throws refuses that request rather than ending core.
 */
export const routeUpgrades = (handlers: UpgradeHandler[]) => (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  // Node takes its own listener off the socket here: a reset before a handler adds one would be uncaught.
  socket.on('error', () => socket.destroy())
  try {
    if (!handlers.some((handle) => handle(req, socket, head))) refuse(socket, '404 Not Found')
  } catch (error) {
    console.warn('[upgrade] refused a request that could not be handled:', error)
    refuse(socket, '400 Bad Request')
  }
}
