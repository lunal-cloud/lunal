import { BRIDGE_ARG, runBridge } from './bridge.ts'
import { SHELLS_ARG } from './config.ts'
import { runScreen, SCREEN_ARG } from './screen/main.ts'
import { CAPTURE_ARG, runCapture } from './screen/windows-capture.ts'

/*
 * One program, five jobs: the daemon; the terminals' shells, which outlive it
 * (shell-host.ts); started by an agent as `lunal-daemon mcp`, the bridge to
 * the tools the daemon runs for it; or on Windows, the desktop's stream
 * (screen/main.ts) and what reads the screen for it
 * (screen/windows-capture.ts). The daemon loads only when it's the one.
 */
if (process.argv[2] === BRIDGE_ARG) runBridge()
else if (process.argv[2] === SHELLS_ARG) (await import('./shell-host.ts')).runShells(process.argv[3]!)
else if (process.argv[2] === SCREEN_ARG) await runScreen()
else if (process.argv[2] === CAPTURE_ARG) await runCapture(process.argv[3]!)
else await import('./daemon.ts')
