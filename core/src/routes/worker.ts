import express, { Router, type Request } from 'express'
import { z } from 'zod'
import { machineFacts } from '../services/machine-gateway.js'
import { claimPairing, isMachineToken, revokeMachineToken } from '../services/machine-service.js'

/** What `lunal-cli worker` calls over HTTP, with no session: its code, then its token, is the login. */
export const workerRouter = Router()

const bearer = (req: Request) => req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''

workerRouter.post('/pair', express.json({ limit: '10kb' }), async (req, res) => {
  const body = z
    .object({
      code: z.string().min(1).max(40),
      machine: machineFacts,
      version: z.string().max(40),
      /** The machine it's paired as now, to pair it again in place. */
      machineId: z.string().min(1).max(64).optional(),
    })
    .parse(req.body)
  res.set('Cache-Control', 'no-store')
  res.json({ data: await claimPairing(body) })
})

/** Whether the worker's token still counts: 204, or 401. */
workerRouter.get('/check', async (req, res) => {
  res.status((await isMachineToken(bearer(req))) ? 204 : 401).end()
})

/** Retires the worker's own token: the machine was unpaired. 204 also when it no longer counted. */
workerRouter.delete('/token', async (req, res) => {
  await revokeMachineToken(bearer(req))
  res.status(204).end()
})
