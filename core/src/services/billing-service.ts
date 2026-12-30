import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from '../config/env.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'

/*
 * The Self-host license: one payment through Polar lets a user start tasks on
 * their own keys. Our database is the source of truth, kept by Polar's
 * webhooks:
 *
 *   order.paid      the license's order: grant it
 *   order.refunded  a full refund of that order: take it back
 *
 * It can also be bought in the iOS app (apple-purchase-service.ts) and the
 * Android app (google-purchase-service.ts).
 * Verified students have it free for a year at a time (student-service.ts).
 *
 * Without Polar configured, or with BILLING_ENABLED=false, billing is off and
 * nobody needs a license.
 */

export const billingEnabled =
  env.BILLING_ENABLED && Boolean(env.POLAR_ACCESS_TOKEN && env.POLAR_WEBHOOK_SECRET && env.POLAR_SELFHOST_PRODUCT_ID)

const apiBase = () => (env.POLAR_SERVER === 'production' ? 'https://api.polar.sh/v1' : 'https://sandbox-api.polar.sh/v1')

const polar = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    console.error(`[polar] ${method} ${path} failed (${res.status}): ${(await res.text()).slice(0, 500)}`)
    throw new HttpError(502, 'billing_unavailable', 'Payments are unavailable right now. Try again in a minute.')
  }
  return (await res.json()) as Record<string, unknown>
}

// --- What the license costs ---

type Price = { amount: number; currency: string }
let priceCache: { at: number; price: Price | null } | null = null
const PRICE_TTL_MS = 10 * 60_000

/** The license's price, from its Polar product, so changing it there needs no deploy. Null if it can't be read. */
const licensePrice = async (): Promise<Price | null> => {
  if (priceCache && Date.now() - priceCache.at < PRICE_TTL_MS) return priceCache.price
  let price: Price | null = null
  try {
    const product = await polar('GET', `/products/${env.POLAR_SELFHOST_PRODUCT_ID}`)
    const fixed = (
      product.prices as { amount_type?: string; price_amount?: number; price_currency?: string; is_archived?: boolean }[] | undefined
    )?.find((p) => p.amount_type === 'fixed' && !p.is_archived)
    if (fixed?.price_amount != null) price = { amount: fixed.price_amount, currency: fixed.price_currency ?? 'usd' }
  } catch {
    // Shown without a price; checkout still has it.
  }
  priceCache = { at: Date.now(), price }
  return price
}

const ORIGINAL_KEY = 'selfhost.originalCents'

/** The crossed-out price shown beside the real one, in cents; 0 for none. Set from the admin dashboard. */
const originalCents = async () => {
  const row = await prisma.appSetting.findUnique({ where: { key: ORIGINAL_KEY } })
  const cents = Number(row?.value ?? 0)
  return Number.isInteger(cents) && cents > 0 ? cents : 0
}

/** For the admin dashboard: the charged price (Polar's) and the crossed-out one. */
export const pricing = async () => {
  const price = billingEnabled ? await licensePrice() : null
  return {
    enabled: billingEnabled,
    currency: (price?.currency ?? 'usd').toUpperCase(),
    licenseCents: price?.amount ?? 0,
    originalCents: await originalCents(),
  }
}

/**
 * Changes the prices: the charged one on the Polar product (its old price is
 * archived; a checkout already open keeps it), the crossed-out one here.
 */
export const setPrices = async (input: { licenseCents: number; originalCents: number }) => {
  if (!billingEnabled) throw new HttpError(404, 'billing_disabled', 'Payments are not set up on this server.')
  const current = await licensePrice()
  if (!current) throw new HttpError(502, 'billing_unavailable', "Couldn't read the current price from Polar.")
  if (input.licenseCents !== current.amount) {
    await polar('PATCH', `/products/${env.POLAR_SELFHOST_PRODUCT_ID}`, {
      prices: [{ amount_type: 'fixed', price_amount: input.licenseCents, price_currency: current.currency }],
    })
    priceCache = null
  }
  await prisma.appSetting.upsert({
    where: { key: ORIGINAL_KEY },
    create: { key: ORIGINAL_KEY, value: String(input.originalCents) },
    update: { value: String(input.originalCents) },
  })
  return pricing()
}

// --- The license ---

/** What decides whether someone has the plan: bought (or granted), or a student's free year. */
export type LicenseFields = { selfHostLicensedAt: Date | null; studentUntil: Date | null }

/** Whether a student's free year is running. */
export const isStudent = (user: { studentUntil: Date | null }, now = new Date()) => user.studentUntil !== null && user.studentUntil > now

/** Whether the user may start tasks. */
export const hasLicense = (user: LicenseFields) => !billingEnabled || user.selfHostLicensedAt !== null || isStudent(user)

/** Throws 402 unless the user may start tasks. Pass the user already loaded to skip reading it. */
export const requireLicense = async (userId: string, known?: LicenseFields) => {
  if (!billingEnabled) return
  // The signed-in user, when the caller has it, saves a read.
  const user =
    known ?? (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { selfHostLicensedAt: true, studentUntil: true } }))
  if (!hasLicense(user)) {
    throw new HttpError(402, 'license_required', 'Get the Self-host plan to start tasks.')
  }
}

/** The Self-host price with no user: for the landing page. */
export const publicPrice = async () => ({
  enabled: billingEnabled,
  /** In the currency's smallest unit (cents). */
  price: billingEnabled ? await licensePrice() : null,
  /** The crossed-out price, in cents; 0 for none. */
  originalPrice: billingEnabled ? await originalCents() : 0,
})

export const billingStatus = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { selfHostLicensedAt: true, studentUntil: true } })
  return {
    /** Payments are set up on this server. When false, everything is free. */
    enabled: billingEnabled,
    plan: 'selfhost' as const,
    licensed: hasLicense(user),
    licensedAt: user.selfHostLicensedAt,
    /** They have it free as a student, until then. Null when not, or when they also bought it. */
    studentUntil: isStudent(user) && !user.selfHostLicensedAt ? user.studentUntil : null,
    /** In the currency's smallest unit (cents). */
    price: billingEnabled ? await licensePrice() : null,
    /** The crossed-out price, in cents; 0 for none. */
    originalPrice: billingEnabled ? await originalCents() : 0,
  }
}

/** A Polar checkout for the license. Returns its URL. */
export const createCheckout = async (user: { id: string; email: string; selfHostLicensedAt: Date | null }) => {
  if (!billingEnabled) throw new HttpError(404, 'billing_disabled', 'Payments are not set up on this server.')
  if (user.selfHostLicensedAt) throw new HttpError(409, 'already_licensed', 'You already have the Self-host plan.')
  const web = env.WEB_ORIGINS[0]
  const checkout = await polar('POST', '/checkouts/', {
    products: [env.POLAR_SELFHOST_PRODUCT_ID],
    external_customer_id: user.id,
    customer_email: user.email,
    metadata: { userId: user.id },
    success_url: `${web}/tasks/new?checkout=success`,
  })
  if (typeof checkout.url !== 'string') throw new HttpError(502, 'billing_unavailable', 'Payments are unavailable right now.')
  return checkout.url
}

/** Polar's customer portal: receipts and invoices. Returns its URL. */
export const createPortal = async (user: { id: string; polarCustomerId: string | null }) => {
  if (!billingEnabled) throw new HttpError(404, 'billing_disabled', 'Payments are not set up on this server.')
  const session = await polar(
    'POST',
    '/customer-sessions/',
    user.polarCustomerId ? { customer_id: user.polarCustomerId } : { external_customer_id: user.id },
  )
  if (typeof session.customer_portal_url !== 'string') {
    throw new HttpError(502, 'billing_unavailable', 'Payments are unavailable right now.')
  }
  return session.customer_portal_url
}

// --- Webhooks ---

/**
 * Checks a delivery's signature (Standard Webhooks: HMAC-SHA256 over
 * `${id}.${timestamp}.${body}`). Polar's secret may be used base64-decoded
 * (after `whsec_`) or as given, depending on how the endpoint was made, so
 * either one verifies.
 */
export const verifyPolarWebhook = (rawBody: Buffer, headers: { id?: string; timestamp?: string; signature?: string }) => {
  const secret = env.POLAR_WEBHOOK_SECRET
  const { id, timestamp, signature } = headers
  if (!secret || !id || !timestamp || !signature || !Number.isFinite(Number(timestamp))) return false
  const content = `${id}.${timestamp}.${rawBody.toString('utf8')}`
  const stripped = secret.startsWith('whsec_') ? secret.slice(6) : secret
  const keys = [Buffer.from(stripped, 'base64'), Buffer.from(secret, 'utf8'), Buffer.from(stripped, 'utf8')]
  for (const entry of signature.split(' ')) {
    const [version, sig] = entry.split(',')
    if (version !== 'v1' || !sig) continue
    const given = Buffer.from(sig, 'base64')
    for (const key of keys) {
      const expected = createHmac('sha256', key).update(content).digest()
      if (given.length === expected.length && timingSafeEqual(given, expected)) return true
    }
  }
  return false
}

type PolarOrder = {
  id: string
  status?: string
  product_id?: string | null
  product?: { id?: string } | null
  items?: { product_id?: string | null }[]
  customer_id?: string
  metadata?: Record<string, unknown>
  customer?: { id?: string; email?: string; external_id?: string | null }
}

const isLicenseOrder = (order: PolarOrder) => {
  const id = env.POLAR_SELFHOST_PRODUCT_ID
  return Boolean(id) && (order.product_id === id || order.product?.id === id || !!order.items?.some((item) => item.product_id === id))
}

/** Whose order it is: our user id as checkout metadata or Polar's external id, else the customer we know. */
const orderUser = async (order: PolarOrder) => {
  const ids = [order.metadata?.userId, order.customer?.external_id].filter((id): id is string => typeof id === 'string')
  for (const id of ids) {
    const user = await prisma.user.findUnique({ where: { id } })
    if (user) return user
  }
  const customerId = order.customer_id ?? order.customer?.id
  return customerId ? prisma.user.findUnique({ where: { polarCustomerId: customerId } }) : null
}

const grantLicense = async (order: PolarOrder) => {
  const user = await orderUser(order)
  if (!user) {
    console.error(`[polar] order ${order.id}: no matching user`)
    return
  }
  await prisma.user.update({
    where: { id: user.id },
    data: {
      selfHostLicensedAt: user.selfHostLicensedAt ?? new Date(),
      selfHostOrderId: order.id,
      polarCustomerId: user.polarCustomerId ?? order.customer_id ?? order.customer?.id ?? null,
    },
  })
  console.log(`[polar] license granted to ${user.id}`)
}

const revokeLicense = async (order: PolarOrder) => {
  // A partial refund keeps the license.
  if (order.status !== 'refunded') return
  const { count } = await prisma.user.updateMany({
    where: { selfHostOrderId: order.id, appleTransactionId: null, googlePurchaseToken: null },
    data: { selfHostLicensedAt: null, selfHostOrderId: null },
  })
  // Bought in the phone app too: that one still counts.
  await prisma.user.updateMany({ where: { selfHostOrderId: order.id }, data: { selfHostOrderId: null } })
  if (count) console.log(`[polar] license refunded (order ${order.id})`)
}

/** Handles one verified delivery, once. False for a delivery already handled. */
export const processPolarWebhook = async (deliveryId: string, event: { type: string; data: unknown }) => {
  const id = `polar:${deliveryId}`
  if (await prisma.webhookEvent.findUnique({ where: { id } })) return false

  const order = event.data as PolarOrder
  if (event.type === 'order.paid' && isLicenseOrder(order)) await grantLicense(order)
  if (event.type === 'order.refunded' && isLicenseOrder(order)) await revokeLicense(order)

  // Recorded only once handled: a failure answers 500 and Polar retries.
  await prisma.webhookEvent.create({ data: { id, type: event.type } }).catch(() => {})
  return true
}
