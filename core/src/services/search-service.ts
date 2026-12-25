import { Worker } from 'node:worker_threads'
import { z } from 'zod'
import { badRequest, HttpError } from '../lib/http-error.js'
import { callSandbox } from './daemon-service.js'
import { absolute, cleanPath, MAX_FILE_BYTES, repoOf } from './file-service.js'
import { quote, tail } from './repo-service.js'

/*
 * Go to File and Search, with ripgrep in the sandbox: it skips
 * .git and what .gitignore ignores, by default.
 */

const MAX_INDEX = 50_000
const MAX_MATCHES = 2_000
const MAX_REPLACE_FILES = 500
const FILE_BATCH = 16
/** Longest preview of a matching line, cut around the first match. */
const PREVIEW = 240

const exec = (userId: string, sandboxId: string, command: string, env?: Record<string, string>) =>
  callSandbox(userId, sandboxId, 'exec', { command, env, timeoutMs: 30_000 }, { timeoutMs: 40_000 })

/** Every file, for Quick Open (⌘P). */
export const fileIndex = async (userId: string, taskId: string) => {
  const { sandboxId, root } = await repoOf(userId, taskId)
  const result = await exec(
    userId,
    sandboxId,
    `cd ${quote(root)} && rg --files --hidden -g '!.git/' 2>/dev/null | head -n ${MAX_INDEX + 1}`,
  )
  const paths = result.stdout.split('\n').filter(Boolean)
  return { paths: paths.slice(0, MAX_INDEX).sort(), truncated: paths.length > MAX_INDEX }
}

/** Query strings say "true"; JSON bodies send true. */
const flag = z.preprocess((value) => value === true || value === 'true' || value === '1', z.boolean())

export const searchQuery = z.object({
  query: z.string().min(1).max(1000),
  regex: flag,
  matchCase: flag,
  wholeWord: flag,
  /** Comma-separated globs: "files to include" / "files to exclude". */
  include: z.string().max(1000).default(''),
  exclude: z.string().max(1000).default(''),
})
export type SearchQuery = z.infer<typeof searchQuery>

const globs = (list: string, negate: boolean) =>
  list
    .split(',')
    .map((glob) => glob.trim())
    .filter(Boolean)
    // "src" means everything under it.
    .map((glob) => (glob.includes('*') || glob.includes('.') ? glob : `${glob.replace(/\/$/, '')}/**`))
    .map((glob) => `-g ${quote(`${negate ? '!' : ''}${glob}`)}`)
    .join(' ')

/** The rg flags for a query; the pattern itself goes in as $Q. */
const rgFlags = (query: SearchQuery) =>
  [
    '--hidden',
    "-g '!.git/'",
    query.matchCase ? '-s' : '-i',
    query.wholeWord ? '-w' : '',
    query.regex ? '' : '-F',
    globs(query.include, false),
    globs(query.exclude, true),
  ]
    .filter(Boolean)
    .join(' ')

const rgMatch = z.object({
  type: z.literal('match'),
  data: z.object({
    path: z.object({ text: z.string() }),
    lines: z.object({ text: z.string().optional() }),
    line_number: z.number(),
    submatches: z.array(z.object({ start: z.number(), end: z.number() })),
  }),
})

/** rg gives byte offsets; JS strings count UTF-16 units. */
const charIndex = (text: string, byte: number) => Buffer.from(text).subarray(0, byte).toString('utf8').length

/** Searches the files: each with its matching lines, the matches as [start, end) in the preview. */
export const searchFiles = async (userId: string, taskId: string, query: SearchQuery) => {
  const { sandboxId, root } = await repoOf(userId, taskId)
  const result = await exec(
    userId,
    sandboxId,
    `cd ${quote(root)} && rg --json --max-columns 2000 ${rgFlags(query)} -e "$Q" 2>&1 | head -n ${MAX_MATCHES * 2 + 500}`,
    { Q: query.query },
  )
  const files = new Map<string, { path: string; matches: { line: number; column: number; text: string; ranges: [number, number][] }[] }>()
  let count = 0
  let truncated = false
  for (const line of result.stdout.split('\n')) {
    if (!line.startsWith('{')) {
      // A bad regex: rg says why.
      if (line.includes('regex parse error') || line.includes('error parsing')) throw badRequest('invalid_regex', tail(result.stdout))
      continue
    }
    let parsed: z.infer<typeof rgMatch>
    try {
      const match = rgMatch.safeParse(JSON.parse(line))
      if (!match.success) continue
      parsed = match.data
    } catch {
      continue
    }
    if (count >= MAX_MATCHES) {
      truncated = true
      break
    }
    const raw = (parsed.data.lines.text ?? '').replace(/\r?\n$/, '')
    let ranges = parsed.data.submatches.map(({ start, end }) => [charIndex(raw, start), charIndex(raw, end)] as [number, number])
    if (!ranges.length) continue
    let text = raw
    const column = ranges[0]![0] + 1
    // Long lines: a window around the first match.
    if (text.length > PREVIEW) {
      const from = Math.max(0, ranges[0]![0] - 40)
      text = (from ? '…' : '') + text.slice(from, from + PREVIEW)
      const shift = from ? from - 1 : 0
      ranges = ranges.map(([a, b]) => [a - shift, b - shift] as [number, number]).filter(([a]) => a >= 0 && a < text.length)
    }
    const path = parsed.data.path.text.replace(/^\.\//, '')
    const file = files.get(path) ?? { path, matches: [] }
    file.matches.push({ line: parsed.data.line_number, column, text, ranges })
    files.set(path, file)
    count += ranges.length
  }
  return { files: [...files.values()], count, truncated }
}

/** Replace All uses JS regular expressions. Some ripgrep patterns have different semantics. */
const jsPattern = (query: SearchQuery) => {
  let source = query.regex ? query.query : query.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (query.wholeWord) source = `\\b(?:${source})\\b`
  try {
    return new RegExp(source, query.matchCase ? 'gm' : 'gim')
  } catch {
    throw badRequest('invalid_regex', 'That regular expression isn’t valid.')
  }
}

/** Keep this self-contained. The sandbox and the fallback run the same replacement code. */
const replaceText = (text: string, pattern: RegExp, replacement: string, regex: boolean) => {
  let hits = 0
  // Regex mode expands $$, $& and numbered captures ($1–$99).
  // We deliberately leave $<name>, $` and $' literal, unlike String.replace.
  // Plain text mode inserts the entire replacement as typed.
  const next = text.replace(pattern, (match, ...args) => {
    hits++
    if (!regex) return replacement
    // After the captures, JS passes the offset, the entire file and, for named groups, a groups object.
    const captureCount = args.length - (typeof args.at(-1) === 'object' ? 3 : 2)
    const captures = args.slice(0, captureCount)
    return replacement.replace(/\$(\$|&|\d{1,2})/g, (token, ref: string) => {
      if (ref === '$') return '$'
      if (ref === '&') return match
      const index = Number(ref)
      if (index > 0 && index <= captureCount) return captures[index - 1] ?? ''
      // With just one capture, $10 means $1 followed by a literal 0.
      const firstDigit = Number(ref[0])
      if (ref.length === 2 && firstDigit > 0 && firstDigit <= captureCount) return (captures[firstDigit - 1] ?? '') + ref[1]
      return token
    })
  })
  return { hits, next }
}

// Both paths keep the confirmation order. Zero means no match, null means the file failed.
const replacementSummary = (paths: string[], hits: (number | null)[]) => {
  const changed = paths.filter((_, i) => (hits[i] ?? 0) > 0)
  const failed = paths.filter((_, i) => hits[i] === null)
  const replaced = hits.reduce<number>((sum, n) => sum + (n ?? 0), 0)
  return { files: changed.length, replaced, ...(failed.length && { changed, failed }) }
}

const REPLACE_MARKER = '__LUNAL_REPLACE__'

/**
 * Runs inside the sandbox (node or bun) so Replace All touches disk locally
 * instead of round-tripping up to 500 files over the daemon WebSocket.
 * Inputs arrive via env vars and stdin (never interpolated into code).
 */
export const IN_SANDBOX_REPLACE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const root = fs.realpathSync(process.env.LUNAL_ROOT || '.');
const source = process.env.LUNAL_SOURCE || '';
const flags = process.env.LUNAL_FLAGS || 'gm';
const isRegex = process.env.LUNAL_REGEX === '1';
const replacement = process.env.LUNAL_REPLACE ?? '';
const maxBytes = Number(process.env.LUNAL_MAX_BYTES || 1048576);
const maxFiles = Number(process.env.LUNAL_MAX_FILES || 500);
const paths = (process.env.LUNAL_PATHS
  ? JSON.parse(process.env.LUNAL_PATHS)
  : fs.readFileSync(0, 'utf8').split('\\0').filter(Boolean)).map(name => name.replace(/^\\.\\//, ''));
if (paths.length > maxFiles) {
  console.error('TOO_MANY_FILES');
  process.exit(4);
}
const pattern = new RegExp(source, flags);
const replaceText = ${replaceText.toString()};
const summary = ${replacementSummary.toString()};
const results = paths.map(rel => {
  try {
    const full = path.resolve(root, rel);
    const name = path.relative(root, full);
    if (!name || path.isAbsolute(name) || name === '..' || name.startsWith('..' + path.sep)) return null;
    const st = fs.lstatSync(full);
    if (!st.isFile() || st.size > maxBytes || fs.realpathSync(full) !== full) return null;
    const buf = fs.readFileSync(full);
    if (buf.length > maxBytes || buf.subarray(0, 8000).includes(0)) return null;
    const text = buf.toString('utf8');
    if (!buf.equals(Buffer.from(text))) return null;
    const { hits, next } = replaceText(text, pattern, replacement, isRegex);
    if (!hits) return 0;
    fs.accessSync(full, fs.constants.W_OK);
    const temp = path.join(path.dirname(full), '.lunal-' + randomUUID() + '.tmp');
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, next, 'utf8');
        fs.fchmodSync(fd, st.mode & 0o777);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, full);
    } catch (error) {
      fs.unlinkSync(temp);
      throw error;
    }
    return hits;
  } catch {
    return null;
  }
});
process.stdout.write('${REPLACE_MARKER}' + JSON.stringify(summary(paths, results)) + '\\n');
`

// Minimal images have no JS runtime on PATH. Keep user regexes off the API event loop
// and bound a slow match, even when several files are waiting for the same worker.
const regexWorker = (pattern: RegExp, replacement: string) => {
  type Output = ReturnType<typeof replaceText> | null
  const worker = new Worker(
    `
      const { parentPort, workerData } = require('node:worker_threads');
      const replaceText = ${replaceText.toString()};
      parentPort.on('message', ([id, text]) => {
        try {
          parentPort.postMessage([id, replaceText(text, workerData.pattern, workerData.replacement, true)]);
        } catch {
          parentPort.postMessage([id, null]);
        }
      });
    `,
    { eval: true, workerData: { pattern, replacement } },
  )
  const pending = new Map<number, (result: Output) => void>()
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const finish of pending.values()) finish(null)
    void worker.terminate()
  }
  worker.once('error', stop)
  worker.once('exit', stop)
  worker.on('message', ([id, result]: [number, Output]) => pending.get(id)?.(result))
  const run = (id: number, text: string) =>
    new Promise<Output>((resolve) => {
      if (stopped) return resolve(null)
      const timer = setTimeout(stop, 5_000)
      pending.set(id, (result) => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(result)
      })
      worker.postMessage([id, text])
    })
  return { run, stop }
}

const replaceViaFiles = async (
  userId: string,
  sandboxId: string,
  root: string,
  paths: string[],
  pattern: RegExp,
  input: { regex: boolean; replace: string },
) => {
  const results: (number | null)[] = []
  let unsupported = false
  const worker = input.regex ? regexWorker(pattern, input.replace) : null
  try {
    for (let i = 0; i < paths.length; i += FILE_BATCH) {
      const batch = paths.slice(i, i + FILE_BATCH)
      const completed = await Promise.allSettled(
        batch.map(async (path, index) => {
          const full = absolute(root, path)
          const read = await callSandbox(userId, sandboxId, 'fs.read', { path: full, maxBytes: MAX_FILE_BYTES })
          if (read.type !== 'file' || read.base64 === null) return null
          const buffer = Buffer.from(read.base64, 'base64')
          if (buffer.length > MAX_FILE_BYTES || buffer.subarray(0, 8000).includes(0)) return null
          const text = buffer.toString('utf8')
          if (!buffer.equals(Buffer.from(text))) return null
          const change = worker ? await worker.run(i + index, text) : replaceText(text, pattern, input.replace, false)
          if (!change) return null
          const { hits, next } = change
          if (!hits) return 0
          await callSandbox(userId, sandboxId, 'fs.replace', { root, path: full, base64: Buffer.from(next).toString('base64') })
          return hits
        }),
      )
      for (const result of completed) results.push(result.status === 'fulfilled' ? result.value : null)
      // Only retry in the sandbox when an old daemon explicitly refused every
      // write. A timeout or a partial success could otherwise apply an edit twice.
      if (batch.length === paths.length && !results.some(Boolean)) {
        const errors = completed.filter((r) => r.status === 'rejected')
        unsupported =
          errors.length > 0 && errors.every(({ reason }) => reason instanceof HttpError && reason.code === 'daemon_unknown_method')
      }
    }
    return { counts: replacementSummary(paths, results), unsupported }
  } finally {
    worker?.stop()
  }
}

// Collect the whole list before writing anything. rg exits 1 when there are no matches.
const listMatches = (root: string, input: SearchQuery) => `
cd ${quote(root)} || exit 2
set -o pipefail
{ rg -l --null ${rgFlags(input)} -e "$Q" . || [ "$?" = 1 ]; } | (
  count=0
  while IFS= read -r -d '' file; do
    (( ++count <= ${MAX_REPLACE_FILES} )) || exit 4
    printf '%s\\0' "$file" || exit 2
  done
)`

const replaceResult = z.object({
  files: z.number().int().min(0).max(MAX_REPLACE_FILES),
  replaced: z.number().int().min(0),
  changed: z.array(z.string().min(1).max(4096)).max(MAX_REPLACE_FILES).optional(),
  failed: z.array(z.string().min(1).max(4096)).max(MAX_REPLACE_FILES).optional(),
})

const readReplaceResult = (stdout: string) => {
  const line = stdout.split('\n').findLast((entry) => entry.startsWith(REPLACE_MARKER))
  try {
    if (line) return replaceResult.parse(JSON.parse(line.slice(REPLACE_MARKER.length)))
  } catch {
    // An invalid response doesn't tell us whether any files were already written.
  }
  throw new HttpError(502, 'replace_failed', 'Invalid replacement result from the sandbox.')
}

const tooManyFiles = () => badRequest('too_many_files', `Replace in at most ${MAX_REPLACE_FILES} files at once.`)

/** Replaces every match in the matching files (or just `paths`): Replace All. */
export const replaceInFiles = async (userId: string, taskId: string, input: SearchQuery & { replace: string; paths?: string[] }) => {
  const { sandboxId, root } = await repoOf(userId, taskId, { forWrite: true })
  const pattern = jsPattern(input)
  const explicitPaths = input.paths && [...new Set(input.paths.map(cleanPath).filter(Boolean))]
  if (explicitPaths && explicitPaths.length > MAX_REPLACE_FILES) throw tooManyFiles()

  const env = {
    LUNAL_ROOT: root,
    LUNAL_SOURCE: pattern.source,
    LUNAL_FLAGS: pattern.flags,
    LUNAL_REGEX: input.regex ? '1' : '0',
    LUNAL_REPLACE: input.replace,
    LUNAL_MAX_BYTES: String(MAX_FILE_BYTES),
    LUNAL_MAX_FILES: String(MAX_REPLACE_FILES),
    // A confirmed path can itself contain spaces, tabs or a newline.
    LUNAL_PATHS: explicitPaths ? JSON.stringify(explicitPaths) : '',
    Q: input.query,
  }
  const runJs = `if command -v node >/dev/null 2>&1; then JS=node; elif command -v bun >/dev/null 2>&1; then JS=bun; else exit 127; fi`
  // Let Bash resolve the workspace (including Git Bash's /c/... paths). Keep
  // MSYS from translating replacement text or regexes that look like paths.
  const script = `cd "$LUNAL_ROOT" && LUNAL_ROOT=. MSYS2_ARG_CONV_EXCL='*' MSYS2_ENV_CONV_EXCL='LUNAL_' "$JS" -e ${quote(IN_SANDBOX_REPLACE_SCRIPT)}`
  const command = explicitPaths
    ? `${runJs}\n${script}`
    : `${runJs}
list=$(mktemp) || exit 2
trap 'rm -f "$list"' EXIT
(${listMatches(root, input)}) > "$list" || exit $?
${script} < "$list"`

  // One batch of literal edits costs two round trips and avoids starting a shell and JS runtime.
  const direct =
    explicitPaths && explicitPaths.length <= FILE_BATCH && !input.regex
      ? await replaceViaFiles(userId, sandboxId, root, explicitPaths, pattern, input)
      : null
  // A single environment variable is limited to 128 KiB on typical Linux sandboxes.
  const runScript = (!direct || direct.unsupported) && Buffer.byteLength(env.LUNAL_PATHS) < 120 * 1024
  const result = runScript ? await exec(userId, sandboxId, command, env) : null
  let counts
  if (!result || result.exitCode === 127) {
    // Fallback for long path lists or minimal images without node or bun.
    let paths = explicitPaths
    if (!paths) {
      const listed = await exec(userId, sandboxId, listMatches(root, input), { Q: input.query })
      if (listed.exitCode === 4) throw tooManyFiles()
      if (listed.exitCode !== 0 || (listed.stdout && !listed.stdout.endsWith('\0'))) {
        throw new HttpError(502, 'replace_failed', 'Could not list all matching files.')
      }
      paths = listed.stdout.split('\0').filter(Boolean).map(cleanPath)
    }
    if (paths.length > MAX_REPLACE_FILES) throw tooManyFiles()
    counts = direct?.counts ?? (await replaceViaFiles(userId, sandboxId, root, paths, pattern, input)).counts
  } else if (result.exitCode === 4) {
    throw tooManyFiles()
  } else if (result.exitCode !== 0) {
    throw new HttpError(502, 'replace_failed', tail(result.stderr || result.stdout) || 'Replace failed.')
  } else {
    counts = readReplaceResult(result.stdout)
  }

  if (!counts.files && !counts.failed?.length && input.paths) throw new HttpError(409, 'nothing_replaced', 'No matches left to replace.')
  return counts
}
