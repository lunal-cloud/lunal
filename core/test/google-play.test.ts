import assert from 'node:assert/strict'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, test, vi } from 'vitest'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PRODUCT = 'cloud.lunal.app.selfhost'
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/cloud.lunal.app/purchases'

const db = {
  user: {
    findUnique: vi.fn(async (): Promise<{ id: string } | null> => null),
    findMany: vi.fn(async (): Promise<{ googlePurchaseToken: string }[]> => []),
    update: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
}
vi.mock('../src/lib/prisma.js', () => ({ prisma: db }))

let play: typeof import('../src/lib/google-play.ts')
let purchases: typeof import('../src/services/google-purchase-service.ts')

beforeAll(async () => {
  process.env.POLAR_ACCESS_TOKEN = process.env.POLAR_WEBHOOK_SECRET = process.env.POLAR_SELFHOST_PRODUCT_ID = 'x'
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = JSON.stringify({
    type: 'service_account',
    client_email: 'play@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  })
  play = await import('../src/lib/google-play.ts')
  purchases = await import('../src/services/google-purchase-service.ts')
})
beforeEach(() => void vi.clearAllMocks())
afterEach(() => vi.unstubAllGlobals())

const paid = {
  productLineItem: [{ productId: PRODUCT }],
  purchaseStateContext: { purchaseState: 'PURCHASED' },
  acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
}
const user = { id: 'u1', selfHostLicensedAt: null }
const refused = (code: string) => (error: unknown) => (error as { code?: string }).code === code

/** Google, answering each call with what `answer` gives for its path. */
const google = (answer: (path: string) => { status?: number; body?: unknown }) => {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: { method?: string }) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'a1', expires_in: 3600 })
    assert.ok(url.startsWith(API), url)
    calls.push(`${init.method} ${url.slice(API.length)}`)
    const { status = 200, body = {} } = answer(url.slice(API.length))
    return Response.json(body, { status })
  })
  return calls
}

test('the service account’s token is an RS256 one Google can check', () => {
  const [head, claims, signature] = play.serviceAccountToken(1000).split('.') as [string, string, string]
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), {
    iss: 'play@example.iam.gserviceaccount.com',
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token',
    iat: 1000,
    exp: 1300,
  })
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), createPublicKey(privateKey), Buffer.from(signature, 'base64url')))
})

test('only the plan, paid for and not refunded, counts', () => {
  const state = (purchaseState: string) => ({ ...paid, purchaseStateContext: { purchaseState } })
  purchases.checkPlayPurchase(paid)
  assert.throws(() => purchases.checkPlayPurchase(null), refused('google_purchase_invalid'))
  assert.throws(
    () => purchases.checkPlayPurchase({ ...paid, productLineItem: [{ productId: 'other' }] }),
    refused('google_purchase_invalid'),
  )
  assert.throws(() => purchases.checkPlayPurchase(state('CANCELLED')), refused('google_purchase_invalid'))
  assert.throws(() => purchases.checkPlayPurchase(state('PENDING')), refused('google_purchase_pending'))
  assert.throws(() => purchases.checkPlayPurchase({ productLineItem: paid.productLineItem }), refused('google_purchase_invalid'))
})

test('a purchase gives the plan, and is acknowledged once', async () => {
  const calls = google(() => ({ body: paid }))
  await purchases.claimGooglePurchase(user, 't/1')
  assert.deepEqual(calls, ['GET /productsv2/tokens/t%2F1', `POST /products/${PRODUCT}/tokens/t%2F1:acknowledge`])
  const [{ where, data }] = db.user.update.mock.calls[0] as unknown as [{ where: object; data: Record<string, unknown> }]
  assert.deepEqual(where, { id: 'u1' })
  assert.equal(data.googlePurchaseToken, 't/1')
  assert.ok(data.selfHostLicensedAt instanceof Date)

  const again = google(() => ({ body: { ...paid, acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' } }))
  await purchases.claimGooglePurchase(user, 't/1')
  assert.equal(again.length, 1)
})

test('the plan is still given when acknowledging fails: the app does it too', async () => {
  vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
  google((path) => (path.endsWith(':acknowledge') ? { status: 500 } : { body: paid }))
  await purchases.claimGooglePurchase(user, 't1')
  assert.equal(db.user.update.mock.calls.length, 1)
})

test('another account’s purchase, a made-up one and Google being down give nothing', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  google(() => ({ body: paid }))
  db.user.findUnique.mockResolvedValueOnce({ id: 'u2' })
  await assert.rejects(purchases.claimGooglePurchase(user, 't1'), refused('google_purchase_taken'))
  google(() => ({ status: 400 }))
  await assert.rejects(purchases.claimGooglePurchase(user, 'made-up'), refused('google_purchase_invalid'))
  google(() => ({ status: 403 }))
  await assert.rejects(purchases.claimGooglePurchase(user, 't1'), refused('google_unavailable'))
  assert.equal(db.user.update.mock.calls.length, 0)
})

test('refunds are read page by page, and only our users’ are taken back', async () => {
  const calls = google((path) =>
    path.includes('token=p2')
      ? { body: { voidedPurchases: [{ purchaseToken: 'b' }] } }
      : { body: { voidedPurchases: [{ purchaseToken: 'a' }], tokenPagination: { nextPageToken: 'p2' } } },
  )
  db.user.findMany.mockResolvedValueOnce([{ googlePurchaseToken: 'b' }])
  await purchases.takeBackRefunded()
  assert.deepEqual(calls, ['GET /voidedpurchases', 'GET /voidedpurchases?token=p2'])
  assert.deepEqual((db.user.findMany.mock.calls[0] as unknown as [{ where: unknown }])[0].where, {
    googlePurchaseToken: { in: ['a', 'b'] },
  })
  assert.deepEqual((db.user.updateMany.mock.calls[0] as unknown as [{ where: unknown }])[0].where, {
    googlePurchaseToken: 'b',
    selfHostOrderId: null,
    tiunUserId: null,
    appleTransactionId: null,
  })
})
