import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { appleProductId, claimApplePurchase } from '../services/apple-purchase-service.js'
import { billingStatus, createCheckout, createPortal, publicPrice } from '../services/billing-service.js'
import { claimGooglePurchase, googleProductId } from '../services/google-purchase-service.js'

export const billingRouter = Router()

/**
 * The Self-host price, without signing in, for the landing page's pricing.
 * Any site may read it, so it sets its own CORS header.
 */
billingRouter.get('/price', async (_req, res) => {
  res.set('Access-Control-Allow-Origin', '*')
  res.set('Cache-Control', 'public, max-age=300')
  res.json({ data: await publicPrice() })
})

billingRouter.use(requireAuth)

/** The user's plan: whether they hold the Self-host license, and its price. */
billingRouter.get('/', async (req, res) => {
  // What the iOS and Android apps sell, null when they can't.
  res.json({ data: { ...(await billingStatus(req.user!.id)), appleProductId, googleProductId } })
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

/** Starts a Polar checkout for the license. */
billingRouter.post('/checkout', async (req, res) => {
  res.json({ data: { url: await createCheckout(req.user!) } })
})

/** Polar's customer portal: receipts and invoices. */
billingRouter.post('/portal', async (req, res) => {
  res.json({ data: { url: await createPortal(req.user!) } })
})
