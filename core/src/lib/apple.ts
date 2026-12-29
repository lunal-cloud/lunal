import { createPrivateKey, sign } from 'node:crypto'
import { env } from '../config/env.js'

const APPLE = 'https://appleid.apple.com'

/** Sign in with Apple's key is set, so a sign-in can be ended. */
export const appleSignInConfigured = Boolean(env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY)

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** What proves to Apple that it's us: a short-lived ES256 token signed with the key. */
export const appleClientSecret = (now = Math.floor(Date.now() / 1000)) => {
  const head = part({ alg: 'ES256', kid: env.APPLE_KEY_ID })
  const claims = part({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: APPLE, sub: env.APPLE_BUNDLE_ID })
  // JWTs take the raw r and s, not Node's default DER.
  const signature = sign('sha256', Buffer.from(`${head}.${claims}`), {
    key: createPrivateKey(env.APPLE_PRIVATE_KEY!),
    dsaEncoding: 'ieee-p1363',
  })
  return `${head}.${claims}.${signature.toString('base64url')}`
}

const post = async (path: string, form: Record<string, string>) => {
  const res = await fetch(`${APPLE}${path}`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.APPLE_BUNDLE_ID, client_secret: appleClientSecret(), ...form }),
    signal: AbortSignal.timeout(10_000),
  })
  const body = await res.text()
  // Its error is a short code ("invalid_grant"); the tokens are never logged.
  if (!res.ok) throw new Error(`Apple answered ${res.status} to ${path}: ${body.slice(0, 200)}`)
  return body
}

/**
 * Ends someone's Sign in with Apple for the app, as Apple asks when an account
 * is deleted. `code` is what the phone got from Apple just now (it lasts five
 * minutes, once): it buys the token that's then revoked.
 */
export const revokeAppleSignIn = async (code: string) => {
  const tokens = JSON.parse(await post('/auth/token', { grant_type: 'authorization_code', code })) as { refresh_token?: string }
  if (!tokens.refresh_token) throw new Error('Apple gave no refresh token')
  await post('/auth/revoke', { token: tokens.refresh_token, token_type_hint: 'refresh_token' })
}
