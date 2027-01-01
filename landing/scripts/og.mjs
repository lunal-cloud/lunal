// Renders the link preview, public/og.png (1200×630), with headless Chrome.
// Run from landing/ after changing the copy or the logo:
//   node --experimental-strip-types scripts/og.mjs
// CHROME=/path/to/chrome overrides where Chrome is looked for.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const landing = process.cwd()
const out = resolve(process.argv[2] ?? 'public/og.png')
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const { agents } = await import(pathToFileURL(join(landing, 'src/lib/marks.ts')).href)
const font = pathToFileURL(join(landing, 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')).href
const logo = `data:image/png;base64,${readFileSync(join(landing, 'public/logo.png')).toString('base64')}`

// The hero's painted ceiling, a little stronger than on the page so it still shows in a small preview.
const ceiling = pathToFileURL(join(landing, 'src/assets/ceiling.webp')).href

// A plain charcoal, a step lighter than the page's dark mode.
const c = { bg: '#131315', ink: '#ededed', text: '#c8c8cc', muted: '#8b8b92', surface: '#1c1c1f', border: '#2d2d32' }

const mark = (name, size) => {
  const m = agents.find((a) => a.name === name)
  return `<svg viewBox="${m.viewBox ?? '0 0 24 24'}" width="${size}" height="${size}" style="color:${m.color ?? c.ink};flex:none"><path d="${m.path}" fill="currentColor"${m.evenodd ? ' fill-rule="evenodd"' : ''}/></svg>`
}
const chips = ['Claude Code', 'Codex', 'Gemini', 'Cursor', 'Copilot', 'OpenCode']
  .map((n) => `<span class="chip">${mark(n, 26)}</span>`)
  .join('')

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: url(${font}) format('woff2'); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
html, body { width: 1200px; height: 630px; overflow: hidden; }
body { font-family: Inter, sans-serif; background: ${c.bg}; color: ${c.ink}; -webkit-font-smoothing: antialiased;
  display: flex; flex-direction: column; justify-content: center; padding-left: 214px; }
body::before { content: ''; position: absolute; inset: 0; z-index: -1; background: url(${ceiling}) top / cover; opacity: 0.2; }
.lockup { display: flex; align-items: center; gap: 36px; }
.lockup img { width: 168px; height: 168px; border-radius: 40px; }
.lockup span { font-size: 196px; line-height: 1; font-weight: 700; letter-spacing: -0.055em; margin-top: -12px; }
p { margin-top: 40px; max-width: 790px; font-size: 32px; line-height: 1.35; color: ${c.text}; letter-spacing: -0.015em; }
.agents { margin-top: 40px; display: flex; align-items: center; }
.chip { width: 54px; height: 54px; border-radius: 999px; background: ${c.surface}; box-shadow: 0 0 0 1.5px ${c.border}; display: grid; place-items: center; margin-right: -10px; }
.more { margin-left: 30px; font-size: 26px; color: ${c.muted}; letter-spacing: -0.01em; }
</style></head><body>
<div class="lockup"><img src="${logo}"><span>Lunal</span></div>
<p>Open-source platform to run your coding agents in the cloud on your own subscriptions.</p>
<div class="agents">${chips}<span class="more">+ more</span></div>
</body></html>`

const page = join(mkdtempSync(join(tmpdir(), 'lunal-og-')), 'og.html')
writeFileSync(page, html)
execFileSync(
  chrome,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=1200,630',
    `--screenshot=${out}`,
    '--virtual-time-budget=2000',
    pathToFileURL(page).href,
  ],
  { stdio: 'ignore' },
)
console.log(out)
