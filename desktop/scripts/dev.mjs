// The app on the web app's dev server (`pnpm dev` at the root), so changes to web/ show at once.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.env.LUNAL_DEV_SERVER ??= 'http://localhost:3000'
try {
  await fetch(process.env.LUNAL_DEV_SERVER)
} catch {
  console.error(`Nothing answers at ${process.env.LUNAL_DEV_SERVER}. Start the web app first: pnpm dev`)
  process.exit(1)
}
const { status } = spawnSync(process.execPath, [fileURLToPath(new URL('./compile.mjs', import.meta.url)), '--shell-only'], {
  stdio: 'inherit',
})
if (status) process.exit(status)
await import('./electron.mjs')
