import { sign } from 'node:crypto'
import { env } from '../config/env.js'

/*
 * The Google Play Developer API, as our service account: what a purchase made
 * in the Android app is, and which ones were refunded.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${env.GOOGLE_PLAY_PACKAGE}/purchases`

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** What's traded for an access token: a short-lived RS256 token signed with the service account's key. */
export const serviceAccountToken = (now = Math.floor(Date.now() / 1000)) => {
  const { client_email, private_key } = env.GOOGLE_PLAY_SERVICE_ACCOUNT!
  const head = part({ alg: 'RS256', typ: 'JWT' })
  const claims = part({ iss: client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 300 })
  return `${head}.${claims}.${sign('sha256', Buffer.from(`${head}.${claims}`), private_key).toString('base64url')}`
}

let access: { token: string; until: number } | null = null
const accessToken = async () => {
  if (access && access.until > Date.now()) return access.token
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: serviceAccountToken() }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Google answered ${res.status} to the service account: ${(await res.text()).slice(0, 200)}`)
  const body = (await res.json()) as { access_token: string; expires_in: number }
  access = { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 }
  return access.token
}

const call = async (path: string, method: 'GET' | 'POST' = 'GET') =>
  fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, ...(method === 'POST' && { 'Content-Type': 'application/json' }) },
    ...(method === 'POST' && { body: '{}' }),
    signal: AbortSignal.timeout(10_000),
  })

const failed = async (what: string, res: Response) =>
  new Error(`Google Play answered ${res.status} to ${what}: ${(await res.text()).slice(0, 300)}`)

/** The parts of a ProductPurchaseV2 we read. */
export interface PlayPurchase {
  productLineItem?: { productId?: string }[]
  purchaseStateContext?: { purchaseState?: string }
  acknowledgementState?: string
}

/** The purchase a token stands for. Null when Google knows no such purchase of ours. */
export const playPurchase = async (token: string): Promise<PlayPurchase | null> => {
  const res = await call(`/productsv2/tokens/${encodeURIComponent(token)}`)
  // Not a token, not this app's, or one that has lapsed.
  if ([400, 404, 410].includes(res.status)) return null
  if (!res.ok) throw await failed('a purchase', res)
  return (await res.json()) as PlayPurchase
}

/** Tells Google the purchase was delivered. One that isn't told in three days is refunded. */
export const acknowledgePlayPurchase = async (productId: string, token: string) => {
  const res = await call(`/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:acknowledge`, 'POST')
  if (!res.ok) throw await failed('an acknowledgement', res)
}

/** The tokens of purchases refunded, charged back or canceled in the last 30 days, which is as far as Google goes. */
export const voidedPlayPurchases = async () => {
  const tokens: string[] = []
  let next: string | undefined
  do {
    const res = await call(`/voidedpurchases${next ? `?token=${encodeURIComponent(next)}` : ''}`)
    if (!res.ok) throw await failed('the refunds', res)
    const page = (await res.json()) as { voidedPurchases?: { purchaseToken: string }[]; tokenPagination?: { nextPageToken?: string } }
    tokens.push(...(page.voidedPurchases ?? []).map((voided) => voided.purchaseToken))
    next = page.tokenPagination?.nextPageToken
  } while (next)
  return tokens
}
