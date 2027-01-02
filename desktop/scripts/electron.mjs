// Starts Electron on what's in dist/. Its binary is downloaded the first time.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const child = spawn('pnpm', ['exec', 'electron', '.', ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  // On Windows pnpm is a script, which only a shell runs.
  shell: process.platform === 'win32',
})
child.on('exit', (code) => process.exit(code ?? 0))
