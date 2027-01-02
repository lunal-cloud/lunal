import { verifyWebhook } from '@clerk/express/webhooks'
import express, { Router } from 'express'
import { env } from '../config/env.js'
import { prisma } from '../lib/prisma.js'
import { appleProductId, processAppleNotification } from '../services/apple-purchase-service.js'
import { polarEnabled, processPolarWebhook, verifyPolarWebhook } from '../services/billing-service.js'
import { processTiunWebhook, tiunEnabled } from '../services/tiun-service.js'
import { endUserAccess } from '../services/user-access.js'
import { deleteUserByClerkId, syncUserFromClerk } from '../services/user-service.js'

export const webhooksRouter = Router()

// Signature verification needs the exact raw bytes, so this router parses its
// own body and must be mounted before express.json().
webhooksRouter.post('/clerk', express.raw({ type: 'application/json', limit: '512kb' }), async (req, res) => {
  if (!env.CLERK_WEBHOOK_SIGNING_SECRET) {
    res.status(503).json({ error: { code: 'webhooks_disabled', message: 'Webhooks are not configured.' } })
    return
  }

  let event
  try {
    event = await verifyWebhook(req, { signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET })
  } catch {
    res.status(400).json({ error: { code: 'invalid_signature', message: 'Webhook verification failed.' } })
    return
  }

  const deliveryId = req.header('svix-id')!
  const alreadyProcessed = await prisma.webhookEvent.findUnique({ where: { id: deliveryId } })
  if (alreadyProcessed) {
    res.json({ received: true, duplicate: true })
    return
  }

  switch (event.type) {
    case 'user.created':
    case 'user.updated': {
      // Treat the event as a signal and re-read the user from Clerk, so a
      // late or replayed delivery can never write stale data.
      const user = await syncUserFromClerk(event.data.id)
      // Banned in Clerk's dashboard. Not for a lock: Clerk sets those on wrong passwords, which anyone can type.
      if (user?.blocked && event.data.banned) await endUserAccess(user.id)
      break
    }
    case 'user.deleted':
      if (event.data.id) await deleteUserByClerkId(event.data.id)
      break
  }

  // Recorded only after a successful sync; a failure returns 500 and Svix retries.
  await prisma.webhookEvent.create({ data: { id: deliveryId, type: event.type } }).catch(() => {})
  res.json({ received: true })
})

// Polar (Standard Webhooks): the Self-host license's orders.
webhooksRouter.post('/polar', express.raw({ type: 'application/json', limit: '512kb' }), async (req, res) => {
  if (!polarEnabled) {
    res.status(503).json({ error: { code: 'webhooks_disabled', message: 'Payments are not configured.' } })
    return
  }
  const headers = {
    id: req.header('webhook-id'),
    timestamp: req.header('webhook-timestamp'),
    signature: req.header('webhook-signature'),
  }
  if (!Buffer.isBuffer(req.body) || !verifyPolarWebhook(req.body, headers)) {
    res.status(400).json({ error: { code: 'invalid_signature', message: 'Webhook verification failed.' } })
    return
  }
  let event: { type: string; data: unknown }
  try {
    event = JSON.parse(req.body.toString('utf8'))
  } catch {
    res.status(400).json({ error: { code: 'invalid_body', message: 'The body is not JSON.' } })
    return
  }
  const handled = await processPolarWebhook(headers.id!, event)
  res.json({ received: true, ...(!handled && { duplicate: true }) })
})

// Tiun: the Self-host license's access. Deliveries are unsigned and carry ids
// only, so the handler re-reads the state from Tiun's API and trusts nothing else.
webhooksRouter.post('/tiun', express.json({ limit: '64kb' }), async (req, res) => {
  if (!tiunEnabled) {
    res.status(503).json({ error: { code: 'webhooks_disabled', message: 'Payments are not configured.' } })
    return
  }
  const handled = await processTiunWebhook((req.body ?? {}) as Parameters<typeof processTiunWebhook>[0])
  res.json({ received: true, ...(!handled && { ignored: true }) })
})

// The App Store (Server Notifications V2): refunds of the plan bought in the iOS app. The body itself is signed.
webhooksRouter.post('/apple', express.json({ limit: '512kb' }), async (req, res) => {
  if (!appleProductId) {
    res.status(503).json({ error: { code: 'webhooks_disabled', message: 'In-app purchases are not configured.' } })
    return
  }
  const signedPayload: unknown = req.body?.signedPayload
  if (typeof signedPayload !== 'string') {
    res.status(400).json({ error: { code: 'invalid_body', message: 'signedPayload is missing.' } })
    return
  }
  // Handling one again changes nothing, so deliveries aren't recorded.
  await processAppleNotification(signedPayload)
  res.json({ received: true })
})
