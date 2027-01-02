import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { protocol } from 'electron'
import { bundledFile, SCHEME } from './addresses.ts'

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

/** Written into the build by web's vite.config.ts, for the one inline script in the page. */
declare const __INLINE_SCRIPT_HASHES__: string

/**
 * Only code that came with the app runs in it. The API, Clerk and previews are
 * reached over the network, and can be on a server of your own (http in development).
 */
const CSP = [
  "default-src 'none'",
  `script-src 'self' ${__INLINE_SCRIPT_HASHES__}`,
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' https: http: data: blob:",
  "media-src 'self' https: http: data: blob:",
  "connect-src 'self' https: wss: http://localhost:* ws://localhost:* data: blob:",
  'frame-src https: http: blob: data:',
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ')

/** Serves the bundled web app from its own origin. Call once Electron is ready. */
export const serveApp = () => {
  const root = join(__dirname, 'renderer')
  protocol.handle(SCHEME, async (request) => {
    const file = request.method === 'GET' ? bundledFile(request.url) : null
    if (!file) return new Response(null, { status: 404 })
    try {
      const body = await readFile(join(root, file))
      const headers: Record<string, string> = {
        'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      }
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP
      return new Response(body, { headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}
