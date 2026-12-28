import assert from 'node:assert/strict'
import { test } from 'vitest'
import { inspect } from 'node:util'
import { MAX_CHARS, redactSecrets } from '../src/lib/redact-logs.ts'

const SECRETS = [
  'e2b_0123456789abcdefABCDEF',
  'sk-ant-api03-AbCdEf0123456789xyz',
  'sk_live_0123456789abcdef',
  'ghp_0123456789abcdefghijABCDEFGHIJ',
  'supersecretvalue42',
  'hunter2pass',
  'qs-token-value-99',
]
const leaks = (text: string) => SECRETS.filter((secret) => text.includes(secret))

test('an SDK error carrying its request (axios-style) loses its credentials', () => {
  const error = Object.assign(new Error('Request failed with status code 401'), {
    config: {
      url: 'https://api.e2b.dev/sandboxes?api_key=qs-token-value-99',
      headers: { Authorization: 'Bearer supersecretvalue42', 'X-API-Key': 'e2b_0123456789abcdefABCDEF', Accept: 'application/json' },
      data: '{"password":"hunter2pass","template":"base"}',
    },
    response: { status: 401, data: { message: 'invalid key sk-ant-api03-AbCdEf0123456789xyz' } },
  })
  const out = redactSecrets(inspect(error, { depth: 6 }))
  assert.deepEqual(leaks(out), [])
  // What helps debugging stays.
  for (const kept of ['Request failed with status code 401', 'api.e2b.dev/sandboxes', 'application/json', 'template', 'status: 401']) {
    assert.ok(out.includes(kept), kept)
  }
})

test('a cause chain, a fetch Headers object and raw header text', () => {
  const headers = new Headers({ authorization: 'Bearer supersecretvalue42', cookie: 'session=hunter2pass' })
  const error = new Error('fetch failed', { cause: Object.assign(new Error('upstream'), { headers }) })
  assert.deepEqual(leaks(redactSecrets(inspect(error, { depth: 6 }))), [])
  assert.deepEqual(leaks(redactSecrets('Authorization: Bearer supersecretvalue42\nCookie: hunter2pass')), [])
  assert.equal(redactSecrets('sent Basic dXNlcjpodW50ZXIycGFzcw=='), 'sent Basic [redacted]')
})

test('URLs with a password, and well-known key formats in plain messages', () => {
  const out = redactSecrets(
    'connect postgres://user:hunter2pass@db:5432/x failed; key ghp_0123456789abcdefghijABCDEFGHIJ and sk_live_0123456789abcdef rejected',
  )
  assert.deepEqual(leaks(out), [])
  assert.ok(out.includes('postgres://user:[redacted]@db:5432/x'))
})

test('a private key block', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----'
  assert.equal(redactSecrets(`key: ${JSON.stringify(pem)}`).includes('MIIEow'), false)
  assert.equal(redactSecrets(pem), '[redacted]')
})

test('ordinary log lines are left alone', () => {
  for (const line of [
    '[sandbox] deleted 3 unused sandbox(es)',
    '[daemon] connected sbx_123 v0.1.0',
    '[task] naming: no title { status: "done", steps: 4 }',
    'max_tokens: 4096, tokens used: 120',
    'core running on http://localhost:4000',
    '[polar] order ord_123: no matching user',
    'Model list fetch failed: TypeError: fetch failed',
    'Basic configuration is missing; Token verification failed',
    'WWW-Authenticate: Bearer realm="api"',
  ]) {
    assert.equal(redactSecrets(line), line)
  }
})

test('values left out before: header lists, Map entries, camelCase and env names, our tokens', () => {
  const sig = 'Q'.repeat(43)
  const cases = [
    inspect({ rawHeaders: ['Authorization', 'Bearer supersecretvalue42', 'Cookie', 'session=hunter2pass'] }),
    inspect(new Map([['cookie', 'session=hunter2pass']])),
    inspect({ 'set-cookie': ['session=hunter2pass; Path=/'] }),
    inspect({ githubToken: 'supersecretvalue42', clientSecret: 'hunter2pass' }),
    'CLERK_SECRET_KEY=hunter2pass E2B_API_KEY=supersecretvalue42',
    'https://x.test/cb?refresh_token=hunter2pass&code=supersecretvalue42',
    `token sbx_1.3.${sig} rejected`,
  ]
  for (const text of cases) {
    const out = redactSecrets(text)
    assert.deepEqual(leaks(out), [], out)
    assert.ok(!out.includes(sig), out)
  }
  assert.ok(redactSecrets(`daemon sbx_1.3.${sig}`).includes('sbx_1.3.[redacted]'))
  assert.equal(redactSecrets('modal ak-0123456789abcdefABCD'), 'modal [redacted]')
})

test('values that are plainly no secret stay', () => {
  for (const line of [inspect({ token: undefined, password: null, hasSecret: true }), 'tokenVersion: 3', 'max_tokens: 4096']) {
    assert.equal(redactSecrets(line), line)
  }
})

test('text past the limit is cut', () => {
  const out = redactSecrets('a'.repeat(MAX_CHARS + 10))
  assert.ok(out.length < MAX_CHARS + 60)
  assert.ok(out.endsWith('[10 more characters not logged]'))
})

test('no input makes it slow', () => {
  const n = MAX_CHARS
  const inputs = [
    `token: '${'\\'.repeat(n)}`,
    `token: "${'\\\\'.repeat(n / 2)}x`,
    'a'.repeat(n),
    'a:'.repeat(n / 2),
    'x://'.repeat(n / 4),
    "token: '".repeat(n / 8),
    'token=a '.repeat(n / 8),
    '-----BEGIN PRIVATE KEY-----'.repeat(n / 27),
    'Basic '.repeat(n / 6),
    `${'a.'.repeat(n / 2)}`,
    `?${'a'.repeat(n)}`,
    ' '.repeat(n),
    ' cookie: ['.repeat(n / 10),
    " cookie: ['".repeat(n / 11),
    'eyJaaaa.eyJ'.repeat(n / 11),
    `'${'a'.repeat(30)}token', `.repeat(n / 40),
  ]
  for (const input of inputs) {
    const started = performance.now()
    redactSecrets(input)
    const ms = performance.now() - started
    assert.ok(ms < 250, `${JSON.stringify(input.slice(0, 30))}… took ${ms.toFixed(0)} ms`)
  }
})

test('every cookie, multi-line values, JWTs, and look-alikes of safe values', () => {
  const jwt = `eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.${'s'.repeat(342)}`
  for (const text of [
    inspect({ 'set-cookie': ['a=hunter2pass; Path=/', 'b=supersecretvalue42'] }),
    'Cookie: a=1; session=hunter2pass',
    'password: "line1\nhunter2pass"',
    'password=false-hunter2pass',
    'password=null.hunter2pass',
    `auth with ${jwt}`,
  ]) {
    const out = redactSecrets(text)
    assert.deepEqual(leaks(out), [], out)
    assert.ok(!out.includes('s'.repeat(50)), out)
  }
})

test("a PAT name, keys in a URL's userinfo, and a stack frame after a value", () => {
  assert.equal(redactSecrets('GH_PAT: hunter2pass'), 'GH_PAT: [redacted]')
  assert.equal(redactSecrets('https://abcdef0123456789abcd@o1.ingest.sentry.io/1'), 'https://[redacted]@o1.ingest.sentry.io/1')
  assert.equal(redactSecrets('https://:hunter2pass@h'), 'https://:[redacted]@h')
  assert.equal(redactSecrets('password=x\n    at fn (a.js)'), 'password=[redacted]\n    at fn (a.js)')
})

test('a pairing code in its command, and a machine’s token', () => {
  const token = `mabc.${'A1b2'.repeat(10)}xyz`
  const out = redactSecrets(`ran echo ABCDE-FGHJK | npx lunal-cli@latest worker connect --url 'https://api.example.com' with ${token}`)
  assert.ok(!out.includes('ABCDE') && !out.includes(token))
  assert.ok(out.includes("--url 'https://api.example.com'"))
})
