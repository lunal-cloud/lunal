import { describe, expect, test } from 'vitest'
import {
  authorizedPartiesFor,
  clerkPartiesFor,
  isAllowedOrigin,
  isAzpAllowedFrom,
  isAzpAllowedWithoutOrigin,
  isNativeAzp,
  isNativeSocket,
} from '../src/lib/origins.ts'

// WEB_ORIGINS for tests (test/setup.ts): http://localhost:3000,https://*.preview.example.com

describe('isAllowedOrigin', () => {
  test('allows exact origins', () => {
    expect(isAllowedOrigin('http://localhost:3000')).toBe(true)
  })

  test('allows one label under a wildcard', () => {
    expect(isAllowedOrigin('https://abc-123.preview.example.com')).toBe(true)
    expect(isAllowedOrigin('https://ABC.preview.example.com')).toBe(true)
  })

  test.each([
    undefined,
    null,
    '',
    'http://localhost:3001',
    'https://localhost:3000',
    'https://preview.example.com',
    'https://a.b.preview.example.com',
    'http://abc.preview.example.com',
    'https://abc.preview.example.com:8443',
    'https://abc.preview.example.com.evil.com',
    'https://abcpreview.example.com',
    'https://-abc.preview.example.com',
  ])('refuses %j', (origin) => {
    expect(isAllowedOrigin(origin)).toBe(false)
  })
})

describe('authorizedPartiesFor', () => {
  test('passes an allowed origin through as the one party', () => {
    expect(authorizedPartiesFor('https://abc.preview.example.com')).toEqual(['https://abc.preview.example.com'])
  })

  test('falls back to the exact origins', () => {
    expect(authorizedPartiesFor('https://evil.com')).toEqual(['http://localhost:3000'])
    expect(authorizedPartiesFor(undefined)).toEqual(['http://localhost:3000'])
  })
})

describe('native apps (no Origin)', () => {
  test('Clerk checks no party without an Origin, and the usual ones with one', () => {
    expect(clerkPartiesFor(undefined)).toEqual([])
    expect(clerkPartiesFor('https://evil.com')).toEqual(['http://localhost:3000'])
    expect(clerkPartiesFor('https://abc.preview.example.com')).toEqual(['https://abc.preview.example.com'])
  })

  test('accepts a token with no azp, or one minted for an exact origin', () => {
    expect(isAzpAllowedWithoutOrigin(undefined)).toBe(true)
    expect(isAzpAllowedWithoutOrigin('http://localhost:3000')).toBe(true)
  })

  test.each(['https://evil.com', 'https://abc.preview.example.com', '', 42])('refuses azp %j', (azp) => {
    expect(isAzpAllowedWithoutOrigin(azp)).toBe(false)
  })
})

describe('the desktop app', () => {
  const DESKTOP = 'lunal-desktop://app'

  test('is allowed on every server, by its exact origin', () => {
    expect(isAllowedOrigin(DESKTOP)).toBe(true)
    expect(isAllowedOrigin('lunal-desktop://evil')).toBe(false)
    expect(isAllowedOrigin('https://app')).toBe(false)
  })

  test('takes its own tokens, with or without azp, and no other origin’s', () => {
    expect(clerkPartiesFor(DESKTOP)).toEqual([])
    expect(isAzpAllowedFrom(undefined, DESKTOP)).toBe(true)
    expect(isAzpAllowedFrom(DESKTOP, DESKTOP)).toBe(true)
    expect(isAzpAllowedFrom('https://evil.com', DESKTOP)).toBe(false)
    expect(isAzpAllowedFrom('http://localhost:3000', DESKTOP)).toBe(false)
  })

  test('changes nothing for requests with no Origin', () => {
    expect(isAzpAllowedFrom(undefined, undefined)).toBe(true)
    expect(isAzpAllowedFrom('https://evil.com', undefined)).toBe(false)
  })

  test('opens terminals', () => {
    expect(isNativeSocket(DESKTOP, 'api.example.com')).toBe(true)
    expect(isNativeAzp(undefined, DESKTOP)).toBe(true)
    expect(isNativeAzp(DESKTOP, DESKTOP)).toBe(true)
    expect(isNativeAzp('https://evil.com', DESKTOP)).toBe(false)
  })
})

describe('WebSockets from the mobile app', () => {
  test('dials with this server as its Origin, or none', () => {
    expect(isNativeSocket('https://api.example.com', 'api.example.com')).toBe(true)
    expect(isNativeSocket('http://192.168.1.5:4000', '192.168.1.5:4000')).toBe(true)
    expect(isNativeSocket('https://api.example.com', 'API.example.com')).toBe(true)
    expect(isNativeSocket(undefined, 'api.example.com')).toBe(true)
  })

  test('through a proxy or a tunnel', () => {
    expect(isNativeSocket('https://api.example.com', '10.0.0.5:4000', 'api.example.com')).toBe(true)
    expect(isNativeSocket('http://localhost:4000', '[::1]:4000', 'x.tunnel.example.com')).toBe(true)
    expect(isNativeSocket('http://localhost:3001', '127.0.0.1:4000')).toBe(false)
    expect(isNativeSocket('https://evil.com', 'localhost:4000', 'api.example.com')).toBe(false)
  })

  test('takes a token with no azp, or for a web origin of ours at the same address', () => {
    expect(isNativeAzp(undefined, 'https://api.example.com')).toBe(true)
    expect(isNativeAzp('https://abc.preview.example.com', 'https://abc.preview.example.com')).toBe(true)
    expect(isNativeAzp('https://abc.preview.example.com', 'https://api.example.com')).toBe(false)
    expect(isNativeAzp('https://evil.com', 'https://evil.com')).toBe(false)
  })

  test.each([
    ['https://evil.com', 'api.example.com'],
    ['https://api.example.com.evil.com', 'api.example.com'],
    ['https://api.example.com:8443', 'api.example.com'],
    ['https://sub.api.example.com', 'api.example.com'],
    ['null', 'api.example.com'],
    ['', 'api.example.com'],
    ['file://', ''],
    ['https://api.example.com', undefined],
  ])('refuses %j at %j', (origin, host) => {
    expect(isNativeSocket(origin, host)).toBe(false)
  })
})
