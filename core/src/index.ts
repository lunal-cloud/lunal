// First: nothing the server logs from here on carries a secret (src/lib/redact-logs.ts).
import './lib/redact-logs-install.js'
// Then: every connection after this falls back to public DNS when the system's fails.
import './lib/dns-fallback.js'
import { app } from './app.js'
import { refreshAcpRegistry } from './agents/acp-registry.js'
import { refreshModelList } from './agents/model-list.js'
import { env } from './config/env.js'
import { prisma } from './lib/prisma.js'
import { closeDaemonConnections, handleDaemonUpgrade } from './services/daemon-gateway.js'
import { serveAgentDesktops } from './services/desktop-service.js'
import { startGoogleRefundCheck } from './services/google-purchase-service.js'
import { loadLegacyTokenCutoff } from './services/sandbox-tokens.js'
import { startSlackWorker } from './services/slack-worker.js'
import { startSandboxSweeper } from './services/sandbox-cleanup.js'
import { recoverInterruptedRuns } from './services/task-service.js'
import { createTerminalServer } from './services/terminal-service.js'
import { servePreviewLinks } from './services/preview-service.js'
import { createDevtoolsServer } from './services/devtools-service.js'
import { closePreviewSockets, handlePreviewUpgrade, serveDesktopActivity, usePreviewDevtools } from './services/preview-gateway.js'

await loadLegacyTokenCutoff()
await recoverInterruptedRuns()
startSandboxSweeper()
const stopSlackWorker = startSlackWorker()
startGoogleRefundCheck()
serveAgentDesktops()
serveDesktopActivity()
servePreviewLinks()
void refreshAcpRegistry()
void refreshModelList()

const server = app.listen(env.PORT, () => {
  console.log(`core running on http://localhost:${env.PORT}`)
})
const terminals = createTerminalServer()
const devtools = createDevtoolsServer()
usePreviewDevtools(devtools)
server.on('upgrade', (req, socket, head) => {
  if (handlePreviewUpgrade(req, socket, head) || handleDaemonUpgrade(req, socket, head)) return
  if (terminals.handleUpgrade(req, socket, head) || devtools.handleUpgrade(req, socket, head)) return
  socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
  socket.destroy()
})

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down`)
  // Daemons reconnect to whichever instance comes up next.
  stopSlackWorker()
  closeDaemonConnections()
  // Open terminals would otherwise keep the server from closing.
  closePreviewSockets()
  for (const client of [...terminals.wss.clients, ...devtools.wss.clients]) client.close(1001, 'shutting down')
  server.close(async () => {
    await prisma.$disconnect()
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
