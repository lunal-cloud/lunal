import { afterEach, describe, expect, test, vi } from 'vitest'
import { HttpError } from '../src/lib/http-error.ts'
import { toHttpError } from '../src/sandbox/errors.ts'
import { ProviderError, type ProviderErrorKind } from '../src/sandbox/types.ts'

const fail = (kind: ProviderErrorKind, message = 'something broke') => toHttpError(new ProviderError(kind, message, 'e2b'), 'E2B')

afterEach(() => vi.restoreAllMocks())

describe('toHttpError', () => {
  test.each([
    ['auth', 422, 'provider_auth_failed'],
    ['not_found', 404, 'provider_not_found'],
    ['invalid_request', 400, 'provider_invalid_request'],
    ['rate_limited', 429, 'provider_rate_limited'],
    ['quota_exceeded', 402, 'provider_quota_exceeded'],
    ['dns', 503, 'provider_dns_failed'],
    ['timeout', 504, 'provider_timeout'],
    ['unavailable', 503, 'provider_unavailable'],
    ['offline', 503, 'machine_offline'],
    ['unknown', 502, 'provider_error'],
  ] as const)('%s → %i %s', (kind, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = fail(kind)
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({ status, code })
  })

  test('tells the user what to do about bad credentials', () => {
    expect(fail('auth', 'invalid key').message).toBe(
      'E2B rejected the saved credentials (invalid key). Update the API key in Settings → Sandboxes.',
    )
  })

  test("clips the provider's own message", () => {
    const message = fail('not_found', 'x'.repeat(400)).message
    expect(message).toHaveLength(301)
  })

  test('logs only the failures that are ours to look at', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fail('auth')
    fail('rate_limited')
    expect(log).not.toHaveBeenCalled()
    fail('unavailable')
    fail('unknown')
    expect(log).toHaveBeenCalledTimes(2)
  })
})
