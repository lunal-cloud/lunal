import { env } from '../config/env.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'

/*
 * The Self-host license bought through Tiun, for buyers in the countries it
 * sells to (billing-service.ts picks; lib/tiun-countries.ts is the list).
 *
 * Tiun has its own accounts (an email and a one-time code), apart from
 * Clerk's. The app opens Tiun's checkout; once Tiun shows the purchase, the
 * app sends Tiun's verification token here (claimTiunPurchase), which links
 * that Tiun account to the user and grants the license. Tiun's webhooks cover
 * a buyer who leaves before that: product_access.add links by verified email,
 * product_access.remove takes the license back. Webhooks are unsigned, so
 * both only re-read the state from Tiun's API.
 *
 * User.tiunUserId is set while a Tiun purchase is in force, and cleared when
 * it's refunded, as the other stores' ids are.
 */

export const tiunEnabled = env.BILLING_ENABLED && Boolean(env.TIUN_API_KEY && env.TIUN_SNIPPET_ID && env.TIUN_SELFHOST_PRODUCT_ID)

const apiBase = () => (env.TIUN_SANDBOX ? 'https://api-sandbox.tiun.live' : 'https://api.tiun.live')

/** A call to Tiun's server API. A 404 comes back as null (no such user or product); other failures throw. */
const tiun = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
  const res = await fetch(`${apiBase()}/live_api/s2s${path}`, {
    method,
    headers: { 'X-TIUN-API-KEY': env.TIUN_API_KEY!, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  })
  if (res.status === 404) return null
  if (!res.ok) {
    console.error(
      `[tiun] ${method} ${path.replace(/\/users\/[^/]+/, '/users/…')} failed (${res.status}): ${(await res.text()).slice(0, 500)}`,
    )
    throw new HttpError(502, 'billing_unavailable', 'Payments are unavailable right now. Try again in a minute.')
  }
  return (await res.json()) as Record<string, unknown>
}

type TiunUser = { userId: string; email: string; productAccess: string[] }

/** What the app opens Tiun's checkout with. The snippet id is public. */
export const tiunCheckout = () => ({
  snippetId: env.TIUN_SNIPPET_ID!,
  productId: env.TIUN_SELFHOST_PRODUCT_ID!,
  sandbox: env.TIUN_SANDBOX,
})

/** Where a Tiun buyer sees their payments and receipts, signing in with the email they bought with. */
export const tiunPortalUrl = () => (env.TIUN_SANDBOX ? 'https://account-sandbox.tiun.io' : 'https://account.tiun.io')

// --- What the license costs ---

type Price = { amount: number; currency: string }

const SYMBOLS: Record<string, string> = { $: 'usd', '€': 'eur', '£': 'gbp', CHF: 'chf' }

/**
 * Reads "$ 4.99 once" (Tiun's pricing line, in English) as cents and a
 * currency. Tiun's API gives the price only as that line.
 */
export const parsePricingLine = (line: string): Price | null => {
  const amount = /(\d+(?:[.,]\d{3})*(?:\.\d{1,2})?)/.exec(line)?.[1]
  if (!amount) return null
  const cents = Math.round(Number(amount.replace(/,/g, '')) * 100)
  if (!Number.isFinite(cents) || cents <= 0) return null
  const symbol = Object.keys(SYMBOLS).find((s) => line.includes(s))
  return { amount: cents, currency: symbol ? SYMBOLS[symbol]! : 'usd' }
}

/** The license's price, from its Tiun product. Throws when Tiun can't be reached. */
export const readTiunPrice = async (): Promise<Price | null> => {
  const product = await tiun('GET', `/v1/products/${encodeURIComponent(env.TIUN_SELFHOST_PRODUCT_ID!)}?language=en`)
  return typeof product?.pricingLine === 'string' ? parsePricingLine(product.pricingLine) : null
}

// --- The license ---

const ownsLicense = (user: TiunUser | null) => !!user?.productAccess?.includes(env.TIUN_SELFHOST_PRODUCT_ID!)

const taken = (email: string) =>
  new HttpError(409, 'purchase_in_use', `The Self-host purchase on ${email} belongs to another Lunal account.`)

/**
 * After Tiun's checkout: checks the Tiun session the app sends (a verification
 * token, good for 5 minutes) and, if that Tiun account owns the license, links
 * it to the user and grants it. Doing it again changes nothing.
 */
export const claimTiunPurchase = async (user: { id: string; selfHostLicensedAt: Date | null }, token: string) => {
  if (!tiunEnabled) throw new HttpError(404, 'billing_disabled', 'Payments are not set up on this server.')
  const verified = (await tiun('POST', '/v2/users/verification', { userVerificationToken: token })) as {
    isAuthenticated?: boolean
    user?: TiunUser | null
  } | null
  if (!verified?.isAuthenticated || !verified.user) {
    throw new HttpError(401, 'tiun_signed_out', 'Your checkout session ended. Open checkout again to sign in.')
  }
  const { userId: tiunUserId, email } = verified.user
  if (!ownsLicense(verified.user)) throw new HttpError(402, 'not_purchased', `There's no Self-host purchase on ${email} yet.`)
  const owner = await prisma.user.findUnique({ where: { tiunUserId }, select: { id: true } })
  if (owner && owner.id !== user.id) throw taken(email)
  try {
    await prisma.user.update({
      where: { id: user.id },
      data: { tiunUserId, selfHostLicensedAt: user.selfHostLicensedAt ?? new Date() },
    })
  } catch (error) {
    // Two accounts at once: the first has it.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw taken(email)
    throw error
  }
  if (!owner) console.log(`[tiun] license granted to ${user.id}`)
}

/** Takes back the plan a refunded purchase gave, unless it was also bought elsewhere. Doing it again changes nothing. */
export const takeBackTiunPurchase = async (tiunUserId: string) => {
  const { count } = await prisma.user.updateMany({
    where: { tiunUserId, selfHostOrderId: null, appleTransactionId: null, googlePurchaseToken: null },
    data: { tiunUserId: null, selfHostLicensedAt: null },
  })
  // Bought through Polar or in a phone app too: that one still counts.
  await prisma.user.updateMany({ where: { tiunUserId }, data: { tiunUserId: null } })
  if (count) console.log('[tiun] license refunded')
}

// --- Webhooks ---

type TiunEvent = { id?: unknown; type?: unknown; payload?: { user_id?: unknown; product_id?: unknown } }

/**
 * Brings one Tiun account's license up to date from Tiun's API: the user it's
 * linked to, else (when it owns the license) a user with the same verified
 * email, so a buyer who left before the app claimed it still gets it.
 */
const syncTiunUser = async (tiunUserId: string) => {
  const info = (await tiun('GET', `/v1/users/${encodeURIComponent(tiunUserId)}/info`)) as TiunUser | null
  // Gone from Tiun: refunded, or the account removed.
  if (!ownsLicense(info)) return takeBackTiunPurchase(tiunUserId)

  const select = { id: true, selfHostLicensedAt: true }
  const linked = await prisma.user.findUnique({ where: { tiunUserId }, select })
  if (linked?.selfHostLicensedAt) return
  const user =
    linked ??
    (info?.email
      ? await prisma.user.findFirst({
          where: { email: { equals: info.email, mode: 'insensitive' }, emailVerified: true, tiunUserId: null },
          select,
        })
      : null)
  if (!user) {
    console.warn('[tiun] purchase with no matching user yet (the app claims it when they come back)')
    return
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { tiunUserId, selfHostLicensedAt: user.selfHostLicensedAt ?? new Date() },
  })
  console.log(`[tiun] license granted to ${user.id}`)
}

/** Handles one delivery, once. False for a delivery already handled or not about the license. */
export const processTiunWebhook = async (event: TiunEvent) => {
  if (typeof event.id !== 'string' || typeof event.type !== 'string') return false
  const id = `tiun:${event.id}`
  if (await prisma.webhookEvent.findUnique({ where: { id } })) return false

  const { user_id: tiunUserId, product_id: productId } = event.payload ?? {}
  const handled =
    (event.type === 'product_access.add' || event.type === 'product_access.remove') &&
    productId === env.TIUN_SELFHOST_PRODUCT_ID &&
    typeof tiunUserId === 'string'
  if (handled) await syncTiunUser(tiunUserId)

  // Recorded only once handled: a failure answers 500 and Tiun retries.
  await prisma.webhookEvent.create({ data: { id, type: event.type } }).catch(() => {})
  return handled
}
