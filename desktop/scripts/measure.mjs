// Memory and startup time of the packaged app (`pnpm --filter desktop run app` first), as Activity
// Monitor counts them, so on a Mac. It runs signed out, with a data folder of its own that's thrown away after.
//   node scripts/measure.mjs [runs=5] [-- extra Electron flags]
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [own, flags] = process.argv.includes('--')
  ? [process.argv.slice(2, process.argv.indexOf('--')), process.argv.slice(process.argv.indexOf('--') + 1)]
  : [process.argv.slice(2), []]
const runs = Number(own[0] ?? 5)
const PORT = 9377
const binary = fileURLToPath(
  new URL(`../release/mac${process.arch === 'arm64' ? '-arm64' : ''}/Lunal.app/Contents/MacOS/Lunal`, import.meta.url),
)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]

/** Runs an expression in the page. */
const evaluate = async (expression) => {
  const [page] = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((target) => target.type === 'page')
  if (!page) throw new Error('No window yet')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)))
  const answer = new Promise((resolve) => (socket.onmessage = ({ data }) => resolve(JSON.parse(data))))
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
  const { result } = await answer
  socket.close()
  return result.result.value
}

/** Each process's memory in MB, by kind. */
const memory = (pid) => {
  const all = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
  const ours = all.filter(([, id, parent]) => Number(id) === pid || Number(parent) === pid)
  return Object.fromEntries(
    ours.map(([, id, , command]) => {
      const kind =
        Number(id) === pid ? 'main' : (/--utility-sub-type=(\w+)/.exec(command)?.[1] ?? /--type=([\w-]+)/.exec(command)?.[1] ?? 'other')
      const report = execFileSync('footprint', ['-p', id, '-f', 'bytes'], { encoding: 'utf8' })
      return [kind, Number(/phys_footprint: (\d+)/.exec(report)?.[1] ?? /Footprint: (\d+)/.exec(report)?.[1]) / 1024 / 1024]
    }),
  )
}

const data = mkdtempSync(join(tmpdir(), 'lunal-measure-'))
const results = []
try {
  // The first launch fills the code cache, so it's reported by itself.
  for (let run = 0; run <= runs; run++) {
    const started = Date.now()
    const child = spawn(binary, [`--user-data-dir=${data}`, `--remote-debugging-port=${PORT}`, ...flags], { stdio: 'ignore' })
    let paint
    while (!paint) {
      if (child.exitCode !== null) throw new Error(`Lunal quit (${child.exitCode})`)
      await wait(50)
      paint = await evaluate(
        `(() => { const p = performance.getEntriesByName('first-contentful-paint')[0]; return p && performance.timeOrigin + p.startTime })()`,
      ).catch(() => undefined)
    }
    await wait(6000)
    const used = memory(child.pid)
    results.push({ paint: Math.round(paint - started), used, total: Object.values(used).reduce((sum, mb) => sum + mb, 0) })
    const gone = new Promise((resolve) => child.on('exit', resolve))
    child.kill()
    await gone
  }
} finally {
  rmSync(data, { recursive: true, force: true })
}

const [first, ...rest] = results
console.log(`First paint: ${first.paint} ms on the first launch, then ${median(rest.map((r) => r.paint))} ms`)
console.log(`Memory: ${Math.round(median(rest.map((r) => r.total)))} MB`)
for (const kind of Object.keys(rest[0].used)) console.log(`  ${kind}: ${Math.round(median(rest.map((r) => r.used[kind] ?? 0)))} MB`)
