import { CloseCode } from '@lunal/shared'
import { registerAgents } from './agents/index.ts'
import { loadConfig, VERSION } from './config.ts'
import { Connection } from './connection.ts'
import { serveTerminals } from './direct.ts'
import { registerDesktopLinks } from './desktop-direct.ts'
import { registerDesktop } from './desktop.ts'
import { registerExec } from './exec.ts'
import { registerFiles } from './files.ts'
import { registerHealth } from './health.ts'
import { registerPorts } from './ports.ts'
import { registerPreviewLinks } from './preview-links.ts'
import { log } from './log.ts'
import { Rpc } from './rpc.ts'
import { registerTerminal } from './terminal.ts'

// One agent's stray failure mustn't end the others, and the terminals, with the daemon: OpenCode's SDK leaves
// one behind each time its event stream is closed.
process.on('unhandledRejection', (error) =>
  log.error('unhandled rejection', { error: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
)

let config
try {
  config = loadConfig()
} catch (error) {
  log.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
}

const rpc = new Rpc()
registerHealth(rpc)
registerExec(rpc)
registerFiles(rpc)
registerTerminal(rpc)
registerPorts(rpc, config.url)
registerDesktop(rpc)
registerDesktopLinks(rpc)
registerPreviewLinks(rpc)
registerAgents(rpc)

const terminalPort = serveTerminals(config.token) ?? undefined

const connection = new Connection({ ...config, terminalPort }, rpc, {
  // Rejected for good (bad token, sandbox gone, replaced, too old): exit rather than retry forever.
  onFinal: (code) => process.exit(code === CloseCode.Replaced ? 0 : 1),
})

log.info('lunal daemon starting', { version: VERSION, pid: process.pid })
connection.start()

const shutdown = (signal: string) => {
  log.info('shutting down', { signal })
  connection.stop()
  // Give the close frame a moment to go out.
  setTimeout(() => process.exit(0), 200)
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
