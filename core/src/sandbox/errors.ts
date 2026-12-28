import { errorReason } from '../lib/error-reason.js'
import { HttpError } from '../lib/http-error.js'
import { ProviderError } from './types.js'

const MAX_MESSAGE = 300

const clip = (message: string) => (message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message)

/**
 * Maps a provider failure to an API error. Provider messages describe the
 * user's own account (bad template, quota, ...), so each is passed through
 * with what to do about it.
 */
export const toHttpError = (error: ProviderError, providerName: string): HttpError => {
  const reason = errorReason(error.cause ?? error)
  switch (error.kind) {
    case 'auth':
      return new HttpError(
        422,
        'provider_auth_failed',
        `${providerName} rejected the saved credentials (${reason}). Update the API key in Settings → Sandboxes.`,
      )
    case 'not_found':
      return new HttpError(404, 'provider_not_found', clip(error.message))
    case 'invalid_request':
      return new HttpError(400, 'provider_invalid_request', clip(error.message))
    case 'rate_limited':
      return new HttpError(429, 'provider_rate_limited', `${providerName} is rate limiting this account (${reason}). Try again shortly.`)
    case 'network_limited':
      return new HttpError(422, 'provider_network_limited', clip(error.message))
    case 'offline':
      return new HttpError(503, 'machine_offline', clip(error.message))
    case 'quota_exceeded':
      return new HttpError(402, 'provider_quota_exceeded', clip(`${providerName}: ${error.message}`))
    case 'dns':
      return new HttpError(
        503,
        'provider_dns_failed',
        `Couldn't reach ${providerName}: this machine's DNS couldn't look up its address. Switch to another DNS server (1.1.1.1 or 8.8.8.8) and try again.`,
      )
    case 'timeout':
      return new HttpError(504, 'provider_timeout', `${providerName} took too long to respond (${reason}). Try again.`)
    case 'unavailable':
      console.error(`[sandbox:${error.provider}]`, error.cause ?? error)
      return new HttpError(
        503,
        'provider_unavailable',
        `${providerName} is unavailable right now: ${reason}. Check ${providerName}'s status page, or try again in a minute.`,
      )
    default:
      console.error(`[sandbox:${error.provider}]`, error.cause ?? error)
      return new HttpError(502, 'provider_error', `${providerName} returned an error: ${reason}`)
  }
}
