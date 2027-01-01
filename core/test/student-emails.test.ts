import assert from 'node:assert/strict'
import { afterEach, expect, test, vi } from 'vitest'

vi.stubEnv('RESEND_API_KEY', 're_test')
vi.stubEnv('EMAIL_FROM', 'Lunal <students@example.com>')
const { sendEmail } = await import('../src/lib/email.ts')
const { approvedEmail, rejectedEmail } = await import('../src/services/student-emails.ts')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('an approval says the school and when the year ends', () => {
  const { html, text } = approvedEmail('Stanford University', new Date('2027-12-24T23:30:00Z'))
  for (const body of [html, text]) {
    assert.match(body, /Stanford University/)
    assert.match(body, /December 24, 2027/)
  }
})

test('a rejection gives the reason when there is one', () => {
  assert.match(rejectedEmail('MIT', 'The ID has expired.').text, /Reason: The ID has expired\./)
  assert.doesNotMatch(rejectedEmail('MIT', null).text, /Reason/)
})

test('a school’s name can’t put HTML in the email', () => {
  const { html } = approvedEmail('<a href="https://evil.com">MIT</a>', new Date())
  assert.doesNotMatch(html, /<a href="https:\/\/evil\.com"/)
  assert.match(html, /&lt;a href=/)
})

test('an email goes to Resend, once per key', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  await sendEmail('ada@example.com', { subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }, 'student-1-approved')
  const [url, init] = fetch.mock.calls[0]!
  assert.equal(url, 'https://api.resend.com/emails')
  assert.equal(new Headers(init.headers).get('Idempotency-Key'), 'student-1-approved')
  assert.deepEqual(JSON.parse(init.body as string), {
    from: 'Lunal <students@example.com>',
    to: ['ada@example.com'],
    subject: 'Hi',
    html: '<p>Hi</p>',
    text: 'Hi',
  })
})

test('a failed email is logged, not thrown', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const email = { subject: 'Hi', html: 'Hi', text: 'Hi' }
  vi.stubGlobal('fetch', async () => new Response('domain not verified', { status: 403 }))
  await sendEmail('ada@example.com', email, 'a')
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline')
  })
  await sendEmail('ada@example.com', email, 'b')
  expect(warn).toHaveBeenCalledTimes(2)
})
