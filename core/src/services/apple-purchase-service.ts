import { readFileSync } from 'node:fs'
import {
  Environment,
  type JWSTransactionDecodedPayload,
  NotificationTypeV2,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
} from '@apple/app-store-server-library'
import { env } from '../config/env.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { billingEnabled } from './billing-service.js'

/*
 * The Self-host plan bought in the iOS app. The phone sends the purchase as
 * Apple signed it; we check that signature and give the plan to whoever is
 * signed in. Apple's server notifications take it back when it's refunded.
 *
 * Purchases in Apple's Sandbox count too: App Review and TestFlight buy there,
 * against this server, without paying.
 */

/** What the iOS app sells, or null when it can't: billing is off, or App Store Connect isn't set up. */
export const appleProductId = billingEnabled && env.APPLE_APP_ID ? env.APPLE_SELFHOST_PRODUCT_ID : null

type Verifier = Pick<SignedDataVerifier, 'verifyAndDecodeTransaction' | 'verifyAndDecodeNotification'>

let cached: Verifier[] | undefined
const verifiers = () => {
  if (cached) return cached
  // Apple Root CA - G3, which signs the App Store's data (apple.com/certificateauthority).
  const roots = [readFileSync(new URL('../../assets/AppleRootCA-G3.cer', import.meta.url))]
  cached = [Environment.PRODUCTION, Environment.SANDBOX].map(
    (environment) => new SignedDataVerifier(roots, true, environment, env.APPLE_BUNDLE_ID, env.APPLE_APP_ID),
  )
  return cached
}

/** Reads something Apple signed, in whichever environment it's from. Throws 400 when it isn't Apple's, 503 when that can't be told now. */
export const readSigned = async <T>(read: (verifier: Verifier) => Promise<T>, from: Verifier[] = verifiers()): Promise<T> => {
  let failure: unknown
  for (const verifier of from) {
    try {
      return await read(verifier)
    } catch (error) {
      failure = error
      if (!(error instanceof VerificationException)) throw error
      if (error.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE)
        throw new HttpError(503, 'apple_unavailable', 'Apple can’t be reached to check the purchase. Try again in a minute.')
      if (error.status !== VerificationStatus.INVALID_ENVIRONMENT && error.status !== VerificationStatus.INVALID_APP_IDENTIFIER) break
    }
  }
  console.warn('[apple] refused signed data:', failure instanceof VerificationException ? VerificationStatus[failure.status] : failure)
  throw new HttpError(400, 'apple_purchase_invalid', 'That purchase couldn’t be verified with Apple.')
}

/** The purchase's lasting ID, when it's the plan and still paid for. */
export const purchaseId = (transaction: JWSTransactionDecodedPayload) => {
  const id = transaction.originalTransactionId
  if (transaction.productId !== env.APPLE_SELFHOST_PRODUCT_ID || !id || transaction.revocationDate)
    throw new HttpError(400, 'apple_purchase_invalid', 'That purchase doesn’t include the Self-host plan.')
  return id
}

const taken = () => new HttpError(409, 'apple_purchase_taken', 'That purchase belongs to another Lunal account.')

/** Gives the user the plan for a purchase from their phone: a new one, or one restored. Doing it again changes nothing. */
export const claimApplePurchase = async (user: { id: string; selfHostLicensedAt: Date | null }, signedTransaction: string) => {
  if (!appleProductId) throw new HttpError(404, 'billing_disabled', 'In-app purchases are not set up on this server.')
  const id = purchaseId(await readSigned((verifier) => verifier.verifyAndDecodeTransaction(signedTransaction)))
  const owner = await prisma.user.findUnique({ where: { appleTransactionId: id }, select: { id: true } })
  if (owner && owner.id !== user.id) throw taken()
  try {
    await prisma.user.update({
      where: { id: user.id },
      data: { appleTransactionId: id, selfHostLicensedAt: user.selfHostLicensedAt ?? new Date() },
    })
  } catch (error) {
    // Two accounts at once: the first has it.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw taken()
    throw error
  }
  if (!owner) console.log(`[apple] license granted to ${user.id}`)
}

/** Apple's server notifications (V2): a refund takes the plan back, unless it was also bought elsewhere. */
export const processAppleNotification = async (signedPayload: string) => {
  const event = await readSigned((verifier) => verifier.verifyAndDecodeNotification(signedPayload))
  if (event.notificationType !== NotificationTypeV2.REFUND && event.notificationType !== NotificationTypeV2.REVOKE) return
  const signed = event.data?.signedTransactionInfo
  if (!signed) return
  const { originalTransactionId: id, productId } = await readSigned((verifier) => verifier.verifyAndDecodeTransaction(signed))
  if (id && productId === env.APPLE_SELFHOST_PRODUCT_ID) await takeBackApplePurchase(id)
}

/** Takes back the plan a refunded purchase gave. Doing it again changes nothing. */
export const takeBackApplePurchase = async (id: string) => {
  const { count } = await prisma.user.updateMany({
    where: { appleTransactionId: id, selfHostOrderId: null, tiunUserId: null, googlePurchaseToken: null },
    data: { appleTransactionId: null, selfHostLicensedAt: null },
  })
  // Bought on the web or on Android too: that one still counts.
  await prisma.user.updateMany({ where: { appleTransactionId: id }, data: { appleTransactionId: null } })
  if (count) console.log(`[apple] license refunded (purchase ${id})`)
}
