import { beforeEach, describe, expect, test, vi } from 'vitest'

/*
 * An admin revoking a paid license, then granting it by hand, must leave no
 * order ID behind: a refund of the old order can't take the new license away.
 * Both sides share one in-memory user row so the webhook's query is exercised.
 */

const PRODUCT = 'prod-license'
process.env.POLAR_SELFHOST_PRODUCT_ID = PRODUCT

const user = {
  id: 'u1',
  clerkId: 'c1',
  polarCustomerId: null as string | null,
  selfHostLicensedAt: new Date('2026-01-01T00:00:00Z') as Date | null,
  selfHostOrderId: 'order-a' as string | null,
  appleTransactionId: null as string | null,
  googlePurchaseToken: null as string | null,
  tiunUserId: null as string | null,
}

const matches = (where: Record<string, unknown>) =>
  Object.entries(where).every(([key, value]) => value === undefined || (user as Record<string, unknown>)[key] === value)

const db = {
  user: {
    findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => (matches(where) ? { ...user } : null)),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      if (where.id !== user.id) return null
      Object.assign(user, data)
      return user
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (!matches(where)) return { count: 0 }
      Object.assign(user, data)
      return { count: 1 }
    }),
  },
  webhookEvent: {
    findUnique: vi.fn(async () => null),
    create: vi.fn(async () => ({})),
  },
}

vi.mock('../src/lib/prisma.js', () => ({ prisma: db }))
vi.mock('../src/lib/clerk.js', () => ({ clerk: { users: { banUser: vi.fn(), unbanUser: vi.fn() } } }))
vi.mock('../src/services/github-service.js', () => ({ disconnectGitHub: vi.fn() }))

const order = (id: string, status: string) => ({ id, status, product_id: PRODUCT, metadata: { userId: user.id } })

beforeEach(() => {
  vi.clearAllMocks()
  user.polarCustomerId = null
  user.selfHostLicensedAt = new Date('2026-01-01T00:00:00Z')
  user.selfHostOrderId = 'order-a'
  user.appleTransactionId = null
  user.googlePurchaseToken = null
  user.tiunUserId = null
})

describe('admin license changes', () => {
  test('revoking clears selfHostOrderId, so a later refund of that order does nothing', async () => {
    const { changeUser } = await import('../src/admin/users.ts')
    const { processPolarWebhook } = await import('../src/services/billing-service.ts')

    await changeUser(user.id, { license: false })
    expect(user.selfHostLicensedAt).toBeNull()
    expect(user.selfHostOrderId).toBeNull()

    await changeUser(user.id, { license: true })
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    expect(user.selfHostOrderId).toBeNull()

    await processPolarWebhook('delivery-1', { type: 'order.refunded', data: order('order-a', 'refunded') })
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    expect(user.selfHostOrderId).toBeNull()
  })

  test('granting a user with no license clears any leftover order ID', async () => {
    const { changeUser } = await import('../src/admin/users.ts')
    user.selfHostLicensedAt = null
    user.selfHostOrderId = 'order-old'
    await changeUser(user.id, { license: true })
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    expect(user.selfHostOrderId).toBeNull()
  })

  test('granting a user who already has a paid license keeps its date and order', async () => {
    const { changeUser } = await import('../src/admin/users.ts')
    const { processPolarWebhook } = await import('../src/services/billing-service.ts')
    const paidAt = new Date('2026-01-01T00:00:00Z')
    user.selfHostLicensedAt = paidAt
    user.selfHostOrderId = 'order-a'

    await changeUser(user.id, { license: true })
    expect(user.selfHostLicensedAt).toBe(paidAt)
    expect(user.selfHostOrderId).toBe('order-a')

    await processPolarWebhook('delivery-4', { type: 'order.refunded', data: order('order-a', 'refunded') })
    expect(user.selfHostLicensedAt).toBeNull()
    expect(user.selfHostOrderId).toBeNull()
  })

  test('a refund still revokes a license that is tied to that order', async () => {
    const { processPolarWebhook } = await import('../src/services/billing-service.ts')
    await processPolarWebhook('delivery-2', { type: 'order.paid', data: order('order-b', 'paid') })
    expect(user.selfHostOrderId).toBe('order-b')

    await processPolarWebhook('delivery-3', { type: 'order.refunded', data: order('order-b', 'refunded') })
    expect(user.selfHostLicensedAt).toBeNull()
    expect(user.selfHostOrderId).toBeNull()
  })

  test('other changes leave the license and its order untouched', async () => {
    const { changeUser } = await import('../src/admin/users.ts')
    await changeUser(user.id, { role: 'ADMIN' })
    expect(user.selfHostOrderId).toBe('order-a')
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: user.id }, data: { role: 'ADMIN' } })
  })
})

describe('a plan bought on the web and in the phone apps', () => {
  test('is kept until both are refunded, in either order', async () => {
    const { processPolarWebhook } = await import('../src/services/billing-service.ts')
    const { takeBackApplePurchase } = await import('../src/services/apple-purchase-service.ts')
    const webRefund = (delivery: string) => processPolarWebhook(delivery, { type: 'order.refunded', data: order('order-a', 'refunded') })

    user.appleTransactionId = 'apple-a'
    await webRefund('delivery-5')
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    expect(user.selfHostOrderId).toBeNull()
    await takeBackApplePurchase('apple-a')
    expect(user.selfHostLicensedAt).toBeNull()

    Object.assign(user, { selfHostLicensedAt: new Date(), selfHostOrderId: 'order-a', appleTransactionId: 'apple-a' })
    await takeBackApplePurchase('apple-a')
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    expect(user.appleTransactionId).toBeNull()
    await webRefund('delivery-6')
    expect(user.selfHostLicensedAt).toBeNull()
  })

  test('and the same with one bought in the Android app', async () => {
    const { processPolarWebhook } = await import('../src/services/billing-service.ts')
    const { takeBackApplePurchase } = await import('../src/services/apple-purchase-service.ts')
    const { takeBackGooglePurchase } = await import('../src/services/google-purchase-service.ts')

    Object.assign(user, { appleTransactionId: 'apple-a', googlePurchaseToken: 'google-a' })
    await processPolarWebhook('delivery-7', { type: 'order.refunded', data: order('order-a', 'refunded') })
    await takeBackApplePurchase('apple-a')
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    await takeBackGooglePurchase('google-a')
    expect(user.selfHostLicensedAt).toBeNull()

    Object.assign(user, { selfHostLicensedAt: new Date(), appleTransactionId: 'apple-a', googlePurchaseToken: 'google-a' })
    await takeBackGooglePurchase('google-a')
    expect(user.selfHostLicensedAt).toBeInstanceOf(Date)
    expect(user.googlePurchaseToken).toBeNull()
  })
})
