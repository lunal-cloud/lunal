import { env } from '../config/env.js'
import { acknowledgePlayPurchase, type PlayPurchase, playPurchase, voidedPlayPurchases } from '../lib/google-play.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { billingEnabled } from './billing-service.js'

/*
 * The Self-host plan bought in the Android app. The phone sends the purchase's
 * token; we ask Google Play what it is and give the plan to whoever is signed
 * in. Refunds are looked for every hour, which needs nothing set up at Google
 * beyond the service account (its notifications would need Pub/Sub).
 *
 * License testers' purchases count too: they're the ones we name in Play Console.
 */

/** What the Android app sells, or null when it can't: billing is off, or Google Play isn't set up. */
export const googleProductId = billingEnabled && env.GOOGLE_PLAY_SERVICE_ACCOUNT ? env.GOOGLE_PLAY_SELFHOST_PRODUCT_ID : null

const REFUND_CHECK_EVERY_MS = 60 * 60_000

/** Throws unless it's the plan, paid for and not refunded. */
export const checkPlayPurchase = (purchase: PlayPurchase | null) => {
  const state = purchase?.purchaseStateContext?.purchaseState
  if (!purchase?.productLineItem?.some((item) => item.productId === env.GOOGLE_PLAY_SELFHOST_PRODUCT_ID))
    throw new HttpError(400, 'google_purchase_invalid', 'That purchase doesn’t include the Self-host plan.')
  if (state === 'PENDING') throw new HttpError(409, 'google_purchase_pending', 'Google Play is still waiting for the payment.')
  if (state !== 'PURCHASED') throw new HttpError(400, 'google_purchase_invalid', 'That purchase was canceled or refunded.')
}

const taken = () => new HttpError(409, 'google_purchase_taken', 'That purchase belongs to another Lunal account.')

/** Gives the user the plan for a purchase from their phone: a new one, or one restored. Doing it again changes nothing. */
export const claimGooglePurchase = async (user: { id: string; selfHostLicensedAt: Date | null }, token: string) => {
  if (!googleProductId) throw new HttpError(404, 'billing_disabled', 'In-app purchases are not set up on this server.')
  const purchase = await playPurchase(token).catch((error) => {
    console.error('[google]', error)
    throw new HttpError(503, 'google_unavailable', 'Google Play can’t be reached to check the purchase. Try again in a minute.')
  })
  checkPlayPurchase(purchase)
  const owner = await prisma.user.findUnique({ where: { googlePurchaseToken: token }, select: { id: true } })
  if (owner && owner.id !== user.id) throw taken()
  try {
    await prisma.user.update({
      where: { id: user.id },
      data: { googlePurchaseToken: token, selfHostLicensedAt: user.selfHostLicensedAt ?? new Date() },
    })
  } catch (error) {
    // Two accounts at once: the first has it.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw taken()
    throw error
  }
  if (!owner) console.log(`[google] license granted to ${user.id}`)
  // The app does this too, but may be closed before it gets to.
  if (purchase?.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED')
    await acknowledgePlayPurchase(googleProductId, token).catch((error) => console.warn('[google]', error))
}

/** Takes back the plan a refunded purchase gave, unless it was also bought elsewhere. Doing it again changes nothing. */
export const takeBackGooglePurchase = async (token: string) => {
  const { count } = await prisma.user.updateMany({
    where: { googlePurchaseToken: token, selfHostOrderId: null, tiunUserId: null, appleTransactionId: null },
    data: { googlePurchaseToken: null, selfHostLicensedAt: null },
  })
  // Bought on the web or on iOS too: that one still counts.
  await prisma.user.updateMany({ where: { googlePurchaseToken: token }, data: { googlePurchaseToken: null } })
  if (count) console.log('[google] license refunded')
}

/** Takes back every plan Google Play has refunded lately. */
export const takeBackRefunded = async () => {
  const tokens = await voidedPlayPurchases()
  if (!tokens.length) return
  const owners = await prisma.user.findMany({ where: { googlePurchaseToken: { in: tokens } }, select: { googlePurchaseToken: true } })
  for (const { googlePurchaseToken } of owners) await takeBackGooglePurchase(googlePurchaseToken!)
}

/** Looks for refunds now and every hour, while the Android app sells the plan. */
export const startGoogleRefundCheck = () => {
  if (!googleProductId) return
  const run = () => void takeBackRefunded().catch((error) => console.error('[google] refund check failed', error))
  run()
  setInterval(run, REFUND_CHECK_EVERY_MS).unref()
}
