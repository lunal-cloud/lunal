import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import express from 'express'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/*
 * Who sells the Self-host plan: Tiun in the countries it sells to, Polar
 * everywhere else, and either one alone when only it is set up. Runs the real
 * billing and webhook routes, with one in-memory user and both providers'
 * APIs faked.
 */

const LICENSE = 'p-test-license'
const POLAR = { POLAR_ACCESS_TOKEN: 'polar-token', POLAR_WEBHOOK_SECRET: 'secret', POLAR_SELFHOST_PRODUCT_ID: 'prod-license' }
const TIUN = { TIUN_API_KEY: 'tiun-key', TIUN_SNIPPET_ID: 'snippet', TIUN_SELFHOST_PRODUCT_ID: LICENSE }

const fresh = () => ({
  id: 'u1',
  email: 'buyer@example.com',
  emailVerified: true,
  polarCustomerId: null as string | null,
  selfHostLicensedAt: null as Date | null,
  selfHostOrderId: null as string | null,
  tiunUserId: null as string | null,
  appleTransactionId: null as string | null,
  googlePurchaseToken: null as string | null,
  studentUntil: null as Date | null,
})
let user = fresh()
let events = new Set<string>()
/** What Tiun says its account t1 owns, and the email on it. */
let tiunAccount: { email: string; productAccess: string[] } | null = null
let calls: string[] = []

const matches = (where: Record<string, unknown>) =>
  Object.entries(where).every(([key, value]) => {
    const mine = (user as Record<string, unknown>)[key]
    if (value && typeof value === 'object' && 'equals' in value) return String(mine).toLowerCase() === String(value.equals).toLowerCase()
    return mine === value
  })
const find = async ({ where }: { where: Record<string, unknown> }) => (matches(where) ? { ...user } : null)
const db = {
  user: {
    findUnique: find,
    findFirst: find,
    findUniqueOrThrow: find,
    update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(user, data),
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (!matches(where)) return { count: 0 }
      Object.assign(user, data)
      return { count: 1 }
    },
  },
  appSetting: { findUnique: async () => null },
  webhookEvent: {
    findUnique: async ({ where }: { where: { id: string } }) => (events.has(where.id) ? where : null),
    create: async ({ data }: { data: { id: string } }) => void events.add(data.id),
  },
}

vi.mock('../src/lib/prisma.js', () => ({ prisma: db }))
vi.mock('../src/lib/clerk.js', () => ({ clerk: {} }))
vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { ...user }
    next()
  },
}))
vi.mock('../src/services/user-service.js', () => ({ deleteUserByClerkId: vi.fn(), syncUserFromClerk: vi.fn() }))

const realFetch = globalThis.fetch
let server: Server | undefined

/** The API with these providers set up. Answers JSON for a path, from a country. */
const start = async (config: Record<string, string>) => {
  vi.resetModules()
  for (const name of [...Object.keys(POLAR), ...Object.keys(TIUN)]) delete process.env[name]
  Object.assign(process.env, config)
  const { billingRouter } = await import('../src/routes/billing.ts')
  const { webhooksRouter } = await import('../src/routes/webhooks.ts')
  const { errorHandler } = await import('../src/middleware/error.ts')
  const app = express()
  app.use('/webhooks', webhooksRouter)
  app.use(express.json())
  app.use('/billing', billingRouter)
  app.use(errorHandler)
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return async (path: string, { country, body, method }: { country?: string; body?: unknown; method?: string } = {}) => {
    const res = await realFetch(`${base}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { ...(country && { 'CF-IPCountry': country }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, any> }
  }
}

beforeEach(() => {
  user = fresh()
  events = new Set()
  tiunAccount = null
  calls = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    calls.push(`${init.method} ${url.hostname}${url.pathname}`)
    if (url.pathname.startsWith('/v1/products/'))
      return Response.json({ prices: [{ amount_type: 'fixed', price_amount: 499, price_currency: 'usd' }] })
    if (url.pathname === '/v1/checkouts/') return Response.json({ url: 'https://polar.sh/checkout/abc' })
    if (url.pathname === '/v1/customer-sessions/') return Response.json({ customer_portal_url: 'https://polar.sh/portal' })
    if (url.pathname.includes('/s2s/v1/products/')) return Response.json({ pricingLine: '€ 5.49 once' })
    if (url.pathname.endsWith('/users/verification')) {
      return Response.json({ isAuthenticated: !!tiunAccount, user: tiunAccount && { userId: 't1', ...tiunAccount } })
    }
    if (url.pathname.endsWith('/users/t1/info'))
      return tiunAccount ? Response.json({ userId: 't1', ...tiunAccount }) : new Response('', { status: 404 })
    throw new Error(`unexpected call: ${input}`)
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)))
  server = undefined
})

describe('with both set up', () => {
  test('a buyer where Tiun sells gets Tiun: its checkout, its price, and Polar as the way out', async () => {
    const call = await start({ ...POLAR, ...TIUN })
    const { body } = await call('/billing', { country: 'US' })
    expect(body.data).toMatchObject({
      enabled: true,
      licensed: false,
      price: { amount: 549, currency: 'eur' },
      checkout: { snippetId: 'snippet', productId: LICENSE, sandbox: false },
      otherCheckout: true,
      paidWith: null,
    })
    expect((await call('/billing/checkout', { country: 'US', method: 'POST' })).body.data.url).toBe(
      'http://localhost:3000/settings/plan?buy=1',
    )
    expect((await call('/billing/checkout', { country: 'US', body: { provider: 'polar' } })).body.data.url).toBe(
      'https://polar.sh/checkout/abc',
    )
  })

  test.each(['IN', 'BR', 'EE', 'XX', 'T1', undefined])('a buyer in %s gets Polar', async (country) => {
    const call = await start({ ...POLAR, ...TIUN })
    const { body } = await call('/billing', { country })
    expect(body.data).toMatchObject({ enabled: true, price: { amount: 499, currency: 'usd' }, checkout: null, otherCheckout: false })
    expect((await call('/billing/checkout', { country, method: 'POST' })).body.data.url).toBe('https://polar.sh/checkout/abc')
    expect(calls.some((c) => c.includes('tiun'))).toBe(false)
  })

  test("the website's price follows the country, and shared caches don't keep it", async () => {
    const call = await start({ ...POLAR, ...TIUN })
    const de = await call('/billing/price', { country: 'DE' })
    expect(de.body.data.price).toEqual({ amount: 549, currency: 'eur' })
    expect(de.headers.get('cache-control')).toContain('private')
    expect((await call('/billing/price', { country: 'IN' })).body.data.price).toEqual({ amount: 499, currency: 'usd' })
  })
})

describe('with only one set up', () => {
  test('Polar alone sells everywhere, as before Tiun', async () => {
    const call = await start(POLAR)
    expect((await call('/billing', { country: 'US' })).body.data).toMatchObject({ enabled: true, checkout: null, otherCheckout: false })
    expect((await call('/billing/checkout', { country: 'US', method: 'POST' })).body.data.url).toBe('https://polar.sh/checkout/abc')
    expect((await call('/webhooks/tiun', { body: { id: 'e1' } })).status).toBe(503)
  })

  test('Tiun alone sells everywhere, with no way out to Polar', async () => {
    const call = await start(TIUN)
    expect((await call('/billing', { country: 'IN' })).body.data).toMatchObject({
      enabled: true,
      checkout: { productId: LICENSE },
      otherCheckout: false,
    })
    expect((await call('/billing/checkout', { country: 'IN', body: { provider: 'polar' } })).status).toBe(404)
    expect((await call('/webhooks/polar', { body: {} })).status).toBe(503)
  })

  test('neither: everything is free', async () => {
    const call = await start({})
    expect((await call('/billing', { country: 'US' })).body.data).toMatchObject({
      enabled: false,
      licensed: true,
      price: null,
      checkout: null,
    })
  })
})

describe('a purchase through Tiun', () => {
  const event = (id: string, type: string) => ({ body: { id, type, payload: { user_id: 't1', product_id: LICENSE } } })

  test('is claimed by the app, and its receipts are on Tiun', async () => {
    const call = await start({ ...POLAR, ...TIUN })
    tiunAccount = { email: 'other@example.com', productAccess: [] }
    expect((await call('/billing/tiun', { body: { token: 'jwt' } })).status).toBe(402)
    expect(user.selfHostLicensedAt).toBeNull()

    tiunAccount.productAccess = [LICENSE]
    expect((await call('/billing/tiun', { body: { token: 'jwt' } })).status).toBe(200)
    expect(user).toMatchObject({ tiunUserId: 't1', selfHostLicensedAt: expect.any(Date) })
    expect((await call('/billing', { country: 'US' })).body.data).toMatchObject({ licensed: true, paidWith: 'tiun' })
    expect((await call('/billing/portal', { method: 'POST' })).body.data.url).toBe('https://account.tiun.io')
    expect((await call('/billing/checkout', { country: 'US', method: 'POST' })).status).toBe(409)
  })

  test('is given by the webhook to a verified email, and taken back on a refund', async () => {
    const call = await start({ ...POLAR, ...TIUN })
    tiunAccount = { email: 'Buyer@Example.com', productAccess: [LICENSE] }
    await call('/webhooks/tiun', event('e1', 'product_access.add'))
    expect(user).toMatchObject({ tiunUserId: 't1', selfHostLicensedAt: expect.any(Date) })

    // A made-up delivery changes nothing: Tiun still says it's theirs.
    await call('/webhooks/tiun', event('e2', 'product_access.remove'))
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)

    tiunAccount.productAccess = []
    await call('/webhooks/tiun', event('e3', 'product_access.remove'))
    expect(user).toMatchObject({ tiunUserId: null, selfHostLicensedAt: null })
  })

  test('is not given to an unverified email', async () => {
    const call = await start({ ...POLAR, ...TIUN })
    user.emailVerified = false
    tiunAccount = { email: user.email, productAccess: [LICENSE] }
    await call('/webhooks/tiun', event('e1', 'product_access.add'))
    expect(user.selfHostLicensedAt).toBeNull()
  })

  test('and one through Polar: the plan is kept until both are refunded, in either order', async () => {
    const call = await start({ ...POLAR, ...TIUN })
    const { processPolarWebhook } = await import('../src/services/billing-service.ts')
    const polarRefund = (id: string) =>
      processPolarWebhook(id, { type: 'order.refunded', data: { id: 'order-a', status: 'refunded', product_id: 'prod-license' } })
    const both = { selfHostLicensedAt: new Date(), selfHostOrderId: 'order-a', tiunUserId: 't1' }
    tiunAccount = { email: user.email, productAccess: [] }

    Object.assign(user, both)
    await polarRefund('p1')
    expect(user).toMatchObject({ selfHostLicensedAt: expect.any(Date), selfHostOrderId: null })
    await call('/webhooks/tiun', event('e1', 'product_access.remove'))
    expect(user.selfHostLicensedAt).toBeNull()

    Object.assign(user, both)
    await call('/webhooks/tiun', event('e2', 'product_access.remove'))
    expect(user).toMatchObject({ selfHostLicensedAt: expect.any(Date), tiunUserId: null })
    await polarRefund('p2')
    expect(user.selfHostLicensedAt).toBeNull()
  })

  test('is kept when one from a phone app is refunded', async () => {
    await start({ ...POLAR, ...TIUN })
    const { takeBackApplePurchase } = await import('../src/services/apple-purchase-service.ts')
    const { takeBackGooglePurchase } = await import('../src/services/google-purchase-service.ts')
    Object.assign(user, { selfHostLicensedAt: new Date(), tiunUserId: 't1', appleTransactionId: 'a1', googlePurchaseToken: 'g1' })
    await takeBackApplePurchase('a1')
    await takeBackGooglePurchase('g1')
    expect(user).toMatchObject({ selfHostLicensedAt: expect.any(Date), appleTransactionId: null, googlePurchaseToken: null })
  })
})
