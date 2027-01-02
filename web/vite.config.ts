import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'

// What this build is: the release version, and an id that changes with every build. The app
// compares its own against /version.json, written beside it, to know a newer one is live.
const version = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version
const build = `${version}+${Date.now().toString(36)}`
// The file icons' version: in their URLs, so browsers can keep them for good (public/_headers).
const iconsVersion = (
  JSON.parse(readFileSync(new URL('./node_modules/material-icon-theme/package.json', import.meta.url), 'utf8')) as { version: string }
).version

const versionFile = (): Plugin => ({
  name: 'lunal-version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version, build }) })
  },
})

/**
 * The desktop app's build (`--mode desktop`, see desktop/): the same app, served from
 * the app itself. Its fonts come with it, so nothing waits on the network to paint,
 * and Clerk goes through Electron.
 */
const desktopBuild = (): Plugin => ({
  name: 'lunal-desktop',
  enforce: 'pre',
  transformIndexHtml: {
    order: 'pre',
    // Google Fonts, and what only a public web page needs.
    handler: (html) =>
      html
        .replace(/\s*<link rel="(?:preconnect|apple-touch-icon)"[^>]*>/g, '')
        .replace(/\s*<link\s+rel="stylesheet"\s+href="https:\/\/fonts[^>]*>/, '')
        .replace(/\s*<meta (?:property="og:|name="(?:twitter:|robots|description))[^>]*>/g, ''),
  },
  // Fontsource adds "Variable" to the names; the app's CSS, editor and terminal use the plain ones.
  transform: (code, id) =>
    id.includes('@fontsource-variable')
      ? code.replaceAll("'Inter Variable'", "'Inter'").replaceAll("'JetBrains Mono Variable'", "'JetBrains Mono'")
      : null,
})

export default defineConfig(({ mode }) => ({
  plugins: [mode === 'desktop' && desktopBuild(), react(), tailwindcss(), versionFile()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_BUILD__: JSON.stringify(build),
    __ICONS_VERSION__: JSON.stringify(iconsVersion),
  },
  resolve: {
    alias: [
      ...(mode === 'desktop'
        ? [
            // Files and pages open in the user's own editor and browser: none of Monaco comes along.
            ...Object.entries({
              BrowserView: 'NotInApp',
              EditorArea: 'NotInApp',
              TaskSidebar: 'TaskSidebar',
              QuickInput: 'QuickInput',
            }).map(([file, instead]) => ({
              find: `@/components/tasks/${file}`,
              replacement: fileURLToPath(new URL(`./src/components/tasks/${instead}.desktop.tsx`, import.meta.url)),
            })),
            // Clerk without its loaders for remote scripts, which the app's CSP refuses anyway: half the size.
            { find: /^@clerk\/clerk-js$/, replacement: '@clerk/clerk-js/no-rhc' },
            {
              find: '@/components/shared/ClerkRoot',
              replacement: fileURLToPath(new URL('./src/components/shared/ClerkRoot.desktop.tsx', import.meta.url)),
            },
          ]
        : []),
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
    ],
    // Clerk's Electron package has to share the app's copies, or its session wouldn't reach the app.
    dedupe: ['@clerk/react', 'react', 'react-dom'],
  },
  ...(mode === 'desktop' && { build: { outDir: '../desktop/dist/renderer', emptyOutDir: true, target: 'chrome150' } }),
  server: {
    port: 3000,
    // Same-origin API in dev: /api → core (WebSockets too, for terminals).
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        ws: true,
        // Behind a gateway that rewrites Origin to http://localhost:3000 (a Lunal
        // sandbox's preview URL), restore the browser's real origin: core checks
        // it against the token's `azp`, which is the real one.
        configure: (proxy) => {
          const restoreOrigin = (proxyReq: import('node:http').ClientRequest, req: import('node:http').IncomingMessage) => {
            const host = req.headers['x-forwarded-host']
            if (!host || !req.headers.origin) return
            const proto = req.headers['x-forwarded-proto'] ?? 'https'
            proxyReq.setHeader('origin', `${String(proto).split(',')[0]}://${String(host).split(',')[0]}`)
          }
          proxy.on('proxyReq', restoreOrigin)
          proxy.on('proxyReqWs', restoreOrigin)
        },
      },
    },
  },
  preview: {
    port: 3000,
  },
}))
