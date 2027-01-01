import { Router, type Request } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { appleProductId, claimApplePurchase } from '../services/apple-purchase-service.js'
import { billingStatus, createCheckout, createPortal, providerFor, publicPrice } from '../services/billing-service.js'
import { claimGooglePurchase, googleProductId } from '../services/google-purchase-service.js'
import { claimTiunPurchase } from '../services/tiun-service.js'

export const billingRouter = Router()

/**
 * The buyer's country, as Cloudflare (in front of the API) reads it from their
 * IP. It only picks who takes the payment, so a made-up one does no harm.
 */
const countryOf = (req: Request) => req.header('cf-ipcountry')

/**
 * The Self-host price, without signing in, for the landing page's pricing.
 * Any site may read it, so it sets its own CORS header.
 */
billingRouter.get('/price', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*')
  // Not for shared caches: the price depends on the visitor's country.
  res.set('Cache-Control', 'private, max-age=300')
  res.json({ data: await publicPrice(countryOf(req)) })
})

billingRouter.use(requireAuth)

/** The user's plan: whether they hold the Self-host license, and its price. */
billingRouter.get('/', async (req, res) => {
  // What the iOS and Android apps sell, null when they can't.
  res.json({ data: { ...(await billingStatus(req.user!.id, countryOf(req))), appleProductId, googleProductId } })
})

/** A purchase made (or restored) in the iOS app, as Apple signed it: gives the plan. */
billingRouter.post('/apple', async (req, res) => {
  const { transaction } = z.object({ transaction: z.string().min(1).max(50_000) }).parse(req.body)
  await claimApplePurchase(req.user!, transaction)
  res.json({ data: { licensed: true } })
})

/** The same from the Android app, as Google Play's purchase token. */
billingRouter.post('/google', async (req, res) => {
  const { purchaseToken } = z.object({ purchaseToken: z.string().min(1).max(2000) }).parse(req.body)
  await claimGooglePurchase(req.user!, purchaseToken)
  res.json({ data: { licensed: true } })
})

/**
 * After Tiun's checkout: { token } is the Tiun session's verification token
 * (tiun.getUserVerificationToken()). Gives the plan if that Tiun account bought it.
 */
billingRouter.post('/tiun', async (req, res) => {
  const { token } = z.object({ token: z.string().min(1).max(8192) }).parse(req.body)
  await claimTiunPurchase(req.user!, token)
  res.json({ data: { licensed: true } })
})

/** Where to buy the license from the buyer's country. { provider: 'polar' } asks for Polar's checkout whatever the country. */
billingRouter.post('/checkout', async (req, res) => {
  const { provider } = z.object({ provider: z.literal('polar').optional() }).parse(req.body ?? {})
  res.json({ data: { url: await createCheckout(req.user!, provider ?? providerFor(countryOf(req))) } })
})

/** Receipts and invoices, on Polar or Tiun. */
billingRouter.post('/portal', async (req, res) => {
  res.json({ data: { url: await createPortal(req.user!) } })
})
