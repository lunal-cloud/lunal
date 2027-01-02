import { describe, expect, test } from 'vitest'
import { bundledFile, externalAddress, frameCookie, linkedPage, originOf } from '../src/addresses.ts'
import { isAppearance } from '../src/bridge.ts'

test('originOf keeps the app’s own scheme', () => {
  expect(originOf('lunal-desktop://app/tasks/1?x=1')).toBe('lunal-desktop://app')
  expect(originOf('http://localhost:3000/a')).toBe('http://localhost:3000')
  expect(originOf('nope')).toBeNull()
})

describe('externalAddress', () => {
  test('opens web pages and mail, nothing else', () => {
    expect(externalAddress('https://lunal.cloud/changelog')).toBe('https://lunal.cloud/changelog')
    expect(externalAddress('mailto:a@example.com')).toBe('mailto:a@example.com')
    for (const address of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://host/share', 'lunal://x', '']) {
      expect(externalAddress(address)).toBeNull()
    }
  })

  test('marks a trip to GitHub as the desktop app’s, once', () => {
    const marked = externalAddress('https://github.com/login/oauth/authorize?client_id=x&state=ab-c.de_f')!
    expect(new URL(marked).searchParams.get('state')).toBe('ab-c.de_f.desktop')
    expect(externalAddress(marked)).toBe(marked)
    expect(externalAddress('https://example.com/?state=a.b')).toBe('https://example.com/?state=a.b')
  })
})

describe('linkedPage', () => {
  test('follows GitHub’s answer and links to tasks', () => {
    expect(linkedPage('lunal-desktop://app/github/callback?code=1&state=a.b.desktop')).toBe('/github/callback?code=1&state=a.b.desktop')
    expect(linkedPage('lunal-desktop://app/tasks/abc-1')).toBe('/tasks/abc-1')
  })

  test.each([
    'lunal-desktop://app/?code=1',
    'lunal-desktop://app/slack/link?token=x',
    'lunal-desktop://other/tasks/1',
    'https://app/tasks/1',
    'lunal-desktop://app/tasks/1/../../settings',
  ])('ignores %s', (link) => expect(linkedPage(link)).toBeNull())
})

describe('bundledFile', () => {
  test('serves files by name, and the app for its pages', () => {
    expect(bundledFile('lunal-desktop://app/')).toBe('index.html')
    expect(bundledFile('lunal-desktop://app/tasks/1')).toBe('index.html')
    expect(bundledFile('lunal-desktop://app/assets/a-1.js?v=2')).toBe('assets/a-1.js')
  })

  test.each(['%2e%2e%2fmain.cjs', '..%2f..%2fpackage.json', 'a%00.js', '..%5cmain.cjs', '%zz'])('refuses %s', (path) =>
    expect(bundledFile(`lunal-desktop://app/${path}`)).toBeNull(),
  )
})

test('frameCookie lets a preview’s cookie into a frame, and keeps the rest of it', () => {
  expect(frameCookie('sid=a=b; Path=/; HttpOnly; SameSite=Lax')).toBe('sid=a=b; Path=/; HttpOnly; SameSite=None; Secure')
  expect(frameCookie('secure=1; secure; samesite=strict')).toBe('secure=1; SameSite=None; Secure')
})

test('isAppearance takes only what the page should send', () => {
  expect(isAppearance({ theme: 'dark', background: 'rgb(17, 17, 19)' })).toBe(true)
  expect(isAppearance({ theme: 'blue', background: 'rgb(17, 17, 19)' })).toBe(false)
  expect(isAppearance({ theme: 'dark', background: 'url(x)' })).toBe(false)
  expect(isAppearance(null)).toBe(false)
})
