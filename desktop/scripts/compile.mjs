// Builds the app into dist/: the web app (dist/renderer), then main and the preload script,
// each one minified file, so Electron opens nothing else at startup and ships no node_modules.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { RELEASES } from './releases.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
// (On Windows pnpm is a script, which only a shell runs.)
const run = (command, args) => {
  const { status, error } = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
  if (error) throw error
  if (status) process.exit(status)
}

if (!process.argv.includes('--shell-only')) {
  run('pnpm', ['--filter', '@lunal/shared', 'build'])
  run('pnpm', ['--filter', 'web', 'build:desktop'])
}

// The page's inline script (the theme, before first paint) runs by its hash; no other inline script does.
const html = new URL('../dist/renderer/index.html', import.meta.url)
// (`pnpm dev` uses the web app's dev server, so there may be no page yet.)
const page = existsSync(html) ? readFileSync(html, 'utf8') : ''
const hashes = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`)
  .join(' ')

const shared = {
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  minify: true,
}
await Promise.all([
  build({
    ...shared,
    entryPoints: ['src/main.ts'],
    outfile: 'dist/main.cjs',
    // Clerk's optional native passkeys, which we don't turn on.
    external: ['electron', '@clerk/electron-passkeys'],
    define: { __INLINE_SCRIPT_HASHES__: JSON.stringify(hashes), __RELEASES__: JSON.stringify(RELEASES) },
  }),
  build({ ...shared, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' }),
])
