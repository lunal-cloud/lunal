import { isUtf8 } from 'node:buffer'
import { formatWithOptions, inspect } from 'node:util'

/*
 * Keeps secrets out of the server's logs. Errors from sandbox providers, Polar,
 * GitHub and the rest are logged whole, and some SDKs put the request they
 * made inside the error: its headers (Authorization, an API key header), its
 * URL (a password, a ?token=). Logs go to the host (Railway…), where more
 * people can read them than can read the database.
 *
 * Everything written to stdout and stderr goes through redactSecrets, so no
 * call site has to remember. Console calls are formatted without colors
 * first, so the patterns see plain text.
 *
 * Every pattern runs in time linear in its input: what's logged can come from
 * outside (an agent's reply, a provider's error), and a pattern that
 * backtracks would let it stall the server. Each starts at a fixed word or is
 * bounded, and none fails after scanning far (an unclosed quote ends at the
 * end of its line). Text past MAX_CHARS isn't logged at all.
 */

const REDACTED = '[redacted]'

/** Longest text logged in one write; the rest is cut. */
export const MAX_CHARS = 64 * 1024

/**
 * Names whose values are secrets, as a header, an object key, JSON, a Map
 * entry or a form field. Any name ending in one of these counts too
 * (githubToken, CLERK_SECRET_KEY, x-webhook-secret).
 */
const SECRET_NAMES =
  'authorization|proxy-authorization|cookie|set-cookie|' +
  '[\\w-]{0,40}?(?:token|secret|password|passwd|pwd|[-_]pat|api[-_]?key|apikey|(?:private|secret|encryption|signing|access|master)[-_]?key)'

/** What separates a name from its value: `:`, `=`, or a Map's `=>`. */
const SEP = '\\s*(?:=>|[:=])\\s*'

/**
 * A quoted value whose opening quote is capture group `n`, line breaks and
 * all. Escapes are skipped, and one left open runs to the end of the text,
 * so it never backtracks.
 */
const quoted = (n: number) => `(['"\`])(?:\\\\[\\s\\S]|(?!\\${n})[^\\\\])*(?:\\${n}|\\\\?(?![\\s\\S]))`

/** A value that's plainly no secret, as a whole word: `false-start` is no such value. */
const NOT_SECRET = '(?:undefined|null|true|false)(?=[\\s,;})\\]]|$)'

type Rule = [RegExp, string | ((match: string, ...groups: string[]) => string)]

const rules: Rule[] = [
  // Every value of a cookie list (`'set-cookie': [ 'a=…', 'b=…' ]`), and everything after a raw
  // `Cookie:` header: its values sit between semicolons, out of reach of the rules below.
  [
    /((?:^|[\s{,(\[])['"]?(?:set-)?cookie['"]?\s*(?:=>|:)\s*\[)([^\]]{0,16384})/gim,
    (_, head: string, list: string) => head + list.replace(/(['"`])(?:\\[\s\S]|(?!\1)[^\\])*(?:\1|$)/g, `$1${REDACTED}$1`),
  ],
  [/((?:^|[\s{,(\[])(?:set-)?cookie\s*:\s*)(?!['"`\[{])[^\n]+/gim, `$1${REDACTED}`],
  // `authorization: 'Bearer …'` (util.inspect), `"api_key":"…"` (JSON), `password='…'`, `'cookie' => '…'`,
  // and the first value of a list (`'set-cookie': [ '…' ]`).
  [new RegExp(`((?:^|[\\s{,(\\[])['"]?(?:${SECRET_NAMES})['"]?${SEP}(?:\\[\\s*)?)${quoted(2)}`, 'gim'), `$1$2${REDACTED}$2`],
  // A name and its value side by side in a list: Node's rawHeaders, `[ 'Authorization', 'Bearer …' ]`.
  [new RegExp(`((['"])(?:${SECRET_NAMES})\\2,\\s*)${quoted(3)}`, 'gim'), `$1$3${REDACTED}$3`],
  // An unquoted value: `Authorization: Bearer abc` in a raw header dump, `API_KEY=abc`. Not a value
  // that's plainly no secret (undefined, null, true, false), a nested object, or one already redacted.
  [
    new RegExp(
      `((?:^|[\\s{,(\\[])(?:${SECRET_NAMES})${SEP})(?!['"\`\\[{<]|${NOT_SECRET})[^\\s,;}\\]]+(?:[ \\t]+(?![\\w-]+${SEP})[^\\s,;}\\]]+)?`,
      'gim',
    ),
    `$1${REDACTED}`,
  ],
  // Credentials anywhere in text: a bearer token, or Basic with its base64 (not "Basic setup").
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, `Bearer ${REDACTED}`],
  [/\bBasic\s+(?=[A-Za-z0-9+/]{0,512}[0-9+/=])[A-Za-z0-9+/]{12,}={0,2}/g, `Basic ${REDACTED}`],
  // A password in a URL: scheme://user:password@host, or scheme://:password@host.
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@'"]{0,256}:)[^\s@/'"]{1,512}@/gi, `$1${REDACTED}@`],
  // A key as the whole of a URL's userinfo: a Sentry DSN, https://<key>@o1.ingest.sentry.io/1.
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/)[A-Za-z0-9_-]{16,256}@/gi, `$1${REDACTED}@`],
  // Secrets in a query string: ?token=, ?refresh_token=, ?api_key=, an OAuth ?code=, a signed URL's signature.
  [/([?&](?:[\w-]{0,40}?(?:token|secret|password|key|signature)|auth|code|sig|X-Amz-Credential)=)[^&\s'"#]+/gi, `$1${REDACTED}`],
  // Well-known key formats, wherever they turn up (an error message quoting the key).
  [
    /\b(?:sk-ant-[\w-]{10,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|[sr]k_(?:live|test)_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|e2b_[A-Za-z0-9]{10,}|dtn_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9+/=]{10,}|polar_[a-z]+_[A-Za-z0-9]{10,}|xox[abprs]-[A-Za-z0-9-]{10,}|a[ks]-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})/g,
    REDACTED,
  ],
  // The code that pairs a machine, in the command it's shown in.
  [/(\becho )[A-Z0-9-]{1,40}(?= \| npx lunal-cli)/g, `$1${REDACTED}`],
  // A JWT, whatever its signature's length.
  [/\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, REDACTED],
  // Our own tokens and tickets (lib/crypto.ts), and JWTs: the 43-character signature after a dot goes.
  // What it signs (a sandbox id and version) stays, for debugging.
  [/(?<=[\w-]\.)[A-Za-z0-9_-]{43}(?![\w-])/g, REDACTED],
  // A private key block (a GitHub App's), with real or escaped (\\n) line breaks. One cut off ends with the text.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$(?![\s\S]))/g, REDACTED],
]

/** `text` with every secret this recognises replaced by [redacted], cut to MAX_CHARS. */
export const redactSecrets = (text: string): string => {
  const cut = text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}… [${text.length - MAX_CHARS} more characters not logged]` : text
  return rules.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement as string), cut)
}

/** console.table's `columns` applied to its rows: each row with only those properties. */
const pickColumns = (data: unknown, columns: readonly string[]) => {
  if (!data || typeof data !== 'object') return data
  const pick = (row: unknown) =>
    row && typeof row === 'object'
      ? Object.fromEntries(columns.filter((key) => key in row).map((key) => [key, (row as Record<string, unknown>)[key]]))
      : row
  return Array.isArray(data) ? data.map(pick) : Object.fromEntries(Object.entries(data).map(([key, row]) => [key, pick(row)]))
}

const METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
let installed = false

type Write = (chunk: unknown, ...rest: unknown[]) => boolean

/**
 * A chunk written to stdout or stderr as the text it stands for, or null when
 * it isn't UTF-8 text (binary, an unknown encoding): that's passed on as is.
 */
const textOf = (chunk: unknown, encoding: unknown): string | null => {
  try {
    if (typeof chunk === 'string') {
      if (encoding === undefined || /^utf-?8$/i.test(String(encoding))) return chunk
      const bytes = Buffer.from(chunk, encoding as BufferEncoding)
      return isUtf8(bytes) ? bytes.toString('utf8') : null
    }
    if (chunk instanceof Uint8Array)
      return isUtf8(chunk) ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('utf8') : null
  } catch {
    // An encoding Node doesn't know: Node's own write will say so.
  }
  return null
}

/** Redacts everything written to stdout and stderr. Once per process; import it before anything that logs. */
export const installLogRedaction = () => {
  if (installed) return
  installed = true

  // The streams themselves: console.group and the rest write through them, and so may a library.
  // Each write is redacted on its own: a secret split across two writes gets past (console writes
  // whole calls at once, so that takes a caller writing a secret piecemeal).
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as Write
    stream.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
      if (typeof encoding === 'function') [encoding, callback] = [undefined, encoding]
      const text = textOf(chunk, encoding)
      // Text goes on as a UTF-8 string, so the encoding it came in no longer applies.
      return text === null ? write(chunk, encoding, callback) : write(redactSecrets(text), 'utf8', callback)
    }) as typeof stream.write
  }

  // The console, formatted without colors: a color code between a name and its value would hide the pair.
  for (const method of METHODS) {
    const original = console[method].bind(console)
    console[method] = (...args: unknown[]) => original(formatWithOptions({ colors: false, depth: 6 }, ...args))
  }
  const log = console.log
  console.dir = (item: unknown, options?: object) => log(inspect(item, { ...options, colors: false }))
  // A table puts a name and its value in different rows, out of the patterns' sight: logged as an object
  // instead, with only the columns asked for.
  console.table = (data: unknown, columns?: readonly string[]) => log(columns ? pickColumns(data, columns) : data)

  // A crash: Node would print it itself, straight to the terminal, past the streams. Print it here
  // instead and exit as Node would. Rejections nobody handles arrive here too (Node's default mode).
  // The exit waits a turn, so handlers added after this one (this is installed first) still run.
  process.on('uncaughtException', (error, origin) => {
    console.error(origin === 'unhandledRejection' ? 'Unhandled rejection:' : 'Uncaught exception:', error)
    process.exitCode = 1
    setImmediate(() => process.exit(1))
  })
}
