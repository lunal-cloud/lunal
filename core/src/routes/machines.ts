import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { createPairing, waitForPairing } from '../services/machine-service.js'

/** Pairing the user's own machines, from the app. What the machine itself calls is in worker.ts. */
export const machinesRouter = Router()
machinesRouter.use(requireAuth)

/** How long a status request waits for the machine: long enough that the dialog asks rarely, short enough for proxies. */
const WAIT_MS = 25_000

machinesRouter.post('/pairings', async (req, res) => {
  const body = z.object({ credentialId: z.string().min(1).max(64).optional() }).parse(req.body ?? {})
  res.set('Cache-Control', 'no-store')
  res.status(201).json({ data: await createPairing(req.user!.id, body) })
})

machinesRouter.get('/pairings/:id', async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params)
  res.json({ data: await waitForPairing(req.user!.id, id, WAIT_MS) })
})
