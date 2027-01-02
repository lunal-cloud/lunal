import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { routeUpgrades } from '../src/lib/upgrades.ts'
import { handleDaemonUpgrade } from '../src/services/daemon-gateway.ts'
import { createDevtoolsServer } from '../src/services/devtools-service.ts'

vi.mock('../src/lib/prisma.ts', () => ({ prisma: {} }))

const devtools = createDevtoolsServer()
const server = createServer()
server.on(
  'upgrade',
  routeUpgrades([
    handleDaemonUpgrade,
    devtools.handleUpgrade,
    (req) => {
      if (req.url !== '/throws') return false
      throw new Error('a handler failed')
    },
  ]),
)
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
})
afterAll(() => {
  server.close()
})

/** The status line of an upgrade sent as raw text: fetch and ws would tidy a bad address first. */
const upgrade = async (target: string, origin?: string) => {
  const socket = connect((server.address() as AddressInfo).port, '127.0.0.1')
  const key = Buffer.alloc(16).toString('base64')
  socket.write(
    `GET ${target} HTTP/1.1\r\nHost: core.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n${origin === undefined ? '' : `Origin: ${origin}\r\n`}\r\n`,
  )
  const [data] = (await once(socket, 'data')) as [Buffer]
  socket.destroy()
  return data.toString().split('\r\n')[0]
}

const panel = `/api/devtools/${'a'.repeat(32)}/client/x`

test.each(['//', '//[', '/nope'])('an upgrade to %s is refused', async (target) => {
  expect(await upgrade(target)).toBe('HTTP/1.1 404 Not Found')
})

test.each(['null', 'nonsense', 'http://', 'https://elsewhere.test'])('a DevTools panel from origin %s is refused', async (origin) => {
  expect(await upgrade(panel, origin)).toBe('HTTP/1.1 403 Forbidden')
})

test('a DevTools panel from our own origin still connects', async () => {
  expect(await upgrade(panel, 'http://core.test')).toBe('HTTP/1.1 101 Switching Protocols')
})

test('a handler that throws refuses the request and the server stays up', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await upgrade('/throws')).toBe('HTTP/1.1 400 Bad Request')
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
  expect(await upgrade('/nope')).toBe('HTTP/1.1 404 Not Found')
})
