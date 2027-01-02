import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DAEMON_PATH, PROTOCOL_VERSION } from '@lunal/shared'
import { afterAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'

/* A sandbox's daemon connection, with what core listens for on it. */

vi.mock('../src/lib/prisma.ts', () => ({ prisma: {} }))
vi.mock('../src/lib/crypto.ts', () => ({
  verifyDaemonToken: async () => ({ id: 'sandbox', status: 'RUNNING', tokenVersion: 0 }),
  verifyLegacyDaemonToken: async () => null,
  legacyDaemonTokensUntil: () => 0,
}))
const { followDaemon, handleDaemonUpgrade, onDaemonEvent } = await import('../src/services/daemon-gateway.ts')

const server = createServer().on('upgrade', handleDaemonUpgrade)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
afterAll(() => {
  server.close()
})

test('a listener that throws on an event leaves core, the connection and the other listeners be', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const daemon = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${DAEMON_PATH}`)
  await once(daemon, 'open')
  daemon.send(JSON.stringify({ type: 'hello', token: 'token', protocol: PROTOCOL_VERSION, version: '1' }))
  await once(daemon, 'message')

  const read = (data: unknown) => (data as { id: string }).id
  const heard: unknown[] = []
  onDaemonEvent('terminal.busy', (_sandbox, data) => void read(data))
  followDaemon('sandbox', { onEvent: (_event, data) => void read(data), onDisconnect: () => read(null) })
  followDaemon('sandbox', { onEvent: (_event, data) => heard.push(data), onDisconnect: () => heard.push('gone') })

  daemon.send(JSON.stringify({ type: 'event', event: 'terminal.busy', data: null }))
  daemon.send(JSON.stringify({ type: 'ping', at: 1 }))
  await once(daemon, 'message')
  expect(heard).toEqual([null])
  expect(logged).toHaveBeenCalledTimes(2)

  daemon.close()
  await vi.waitFor(() => expect(heard).toEqual([null, 'gone']))
  expect(logged).toHaveBeenCalledTimes(3)
})
