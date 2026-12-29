import assert from 'node:assert/strict'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { Environment, SignedDataVerifier, VerificationException, VerificationStatus } from '@apple/app-store-server-library'
import { afterEach, beforeAll, test, vi } from 'vitest'

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const PRODUCT = 'cloud.lunal.app.selfhost'

let apple: typeof import('../src/lib/apple.ts')
let purchases: typeof import('../src/services/apple-purchase-service.ts')

beforeAll(async () => {
  process.env.APPLE_TEAM_ID = 'TEAM'
  process.env.APPLE_KEY_ID = 'KEY'
  // As a single-line env value.
  process.env.APPLE_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().replaceAll('\n', '\\n')
  apple = await import('../src/lib/apple.ts')
  purchases = await import('../src/services/apple-purchase-service.ts')
})
afterEach(() => vi.unstubAllGlobals())

const refused = (code: string) => (error: unknown) => (error as { code?: string }).code === code

test('the client secret is an ES256 token Apple can check', () => {
  const [head, claims, signature] = apple.appleClientSecret(1000).split('.') as [string, string, string]
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'KEY' })
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), {
    iss: 'TEAM',
    iat: 1000,
    exp: 1300,
    aud: 'https://appleid.apple.com',
    sub: 'cloud.lunal.app',
  })
  const key = { key: createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })), dsaEncoding: 'ieee-p1363' as const }
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, 'base64url')))
})

test('ending a sign-in trades the code for a token, then revokes it', async () => {
  const calls: [string, Record<string, string>][] = []
  vi.stubGlobal('fetch', async (url: string, init: { body: URLSearchParams }) => {
    calls.push([url, Object.fromEntries(init.body)])
    return new Response(url.endsWith('/token') ? JSON.stringify({ refresh_token: 'r1' }) : '')
  })
  await apple.revokeAppleSignIn('code1')
  assert.deepEqual(
    calls.map(([url]) => url),
    ['https://appleid.apple.com/auth/token', 'https://appleid.apple.com/auth/revoke'],
  )
  assert.equal(calls[0]![1].code, 'code1')
  assert.equal(calls[0]![1].client_id, 'cloud.lunal.app')
  assert.equal(calls[1]![1].token, 'r1')
})

test('a code Apple refuses is an error', async () => {
  vi.stubGlobal('fetch', async () => new Response('{"error":"invalid_grant"}', { status: 400 }))
  await assert.rejects(apple.revokeAppleSignIn('old'), /invalid_grant/)
})

test('only the plan, still paid for, counts', () => {
  const paid = { productId: PRODUCT, originalTransactionId: '1' }
  assert.equal(purchases.purchaseId(paid), '1')
  assert.throws(() => purchases.purchaseId({ ...paid, revocationDate: 1 }), refused('apple_purchase_invalid'))
  assert.throws(() => purchases.purchaseId({ ...paid, productId: 'other' }), refused('apple_purchase_invalid'))
})

test('a Sandbox purchase (App Review) is read after Production says it isn’t its own', async () => {
  const verifier = (answer: string | VerificationStatus) => ({
    verifyAndDecodeTransaction: async () => {
      if (typeof answer === 'string') return { originalTransactionId: answer }
      throw new VerificationException(answer)
    },
    verifyAndDecodeNotification: async () => ({}),
  })
  const read = (...answers: (string | VerificationStatus)[]) =>
    purchases.readSigned((v) => v.verifyAndDecodeTransaction(''), answers.map(verifier))
  assert.deepEqual(await read(VerificationStatus.INVALID_ENVIRONMENT, 'sandbox'), { originalTransactionId: 'sandbox' })
  await assert.rejects(read(VerificationStatus.VERIFICATION_FAILURE, 'never asked'), refused('apple_purchase_invalid'))
  await assert.rejects(read(VerificationStatus.RETRYABLE_VERIFICATION_FAILURE, 'never asked'), refused('apple_unavailable'))
})

test('a purchase Apple didn’t sign is refused', async () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = { bundleId: 'cloud.lunal.app', productId: PRODUCT, originalTransactionId: '1', signedDate: Date.now() }
  for (const environment of ['Production', 'Sandbox', 'Xcode', 'LocalTesting']) {
    const forged = `${part({ alg: 'ES256', x5c: [] })}.${part({ ...body, environment })}.${part({})}`
    const verifiers = [new SignedDataVerifier([], false, Environment.SANDBOX, 'cloud.lunal.app')]
    await assert.rejects(
      purchases.readSigned((v) => v.verifyAndDecodeTransaction(forged), verifiers),
      refused('apple_purchase_invalid'),
    )
  }
})
