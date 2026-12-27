import { json, Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { SANDBOX_LIMIT } from '../middleware/body-limit.js'
import { callDaemon, daemonStatus } from '../services/daemon-gateway.js'
import {
  createSandbox,
  destroySandbox,
  getSandbox,
  getSandboxPreviewUrl,
  listSandboxes,
  refreshSandbox,
  syncSandboxes,
  toListedSandboxDto,
  toSandboxDto,
} from '../services/sandbox-service.js'

export const sandboxesRouter = Router()
sandboxesRouter.use(requireAuth)
// Large env bodies are parsed after auth, without gzip inflation.
const sandboxJson = json({ limit: SANDBOX_LIMIT, inflate: false })

const idParam = z.object({ id: z.string().min(1).max(64) })
const envVars = z
  .record(
    z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Invalid env var name')
      .max(128),
    z.string().max(32_768),
  )
  .refine((value) => Object.keys(value).length <= 100, 'At most 100 env vars.')
const port = z.coerce.number().int().min(1).max(65_535)

sandboxesRouter.get('/', async (req, res) => {
  const { active } = z.object({ active: z.enum(['true', 'false']).default('false') }).parse(req.query)
  const sandboxes = await listSandboxes(req.user!.id, { activeOnly: active === 'true' })
  res.json({ data: sandboxes.map(toListedSandboxDto) })
})

/** The active ones, after asking each one's provider: ones deleted or paused there are updated here. */
sandboxesRouter.post('/sync', async (req, res) => {
  await syncSandboxes(req.user!.id)
  const sandboxes = await listSandboxes(req.user!.id, { activeOnly: true })
  res.json({ data: sandboxes.map(toListedSandboxDto) })
})

sandboxesRouter.post('/', sandboxJson, async (req, res) => {
  const body = z
    .object({
      credentialId: z.string().min(1).max(64),
      template: z.string().trim().max(256).optional(),
      env: envVars.optional(),
      /** 1 minute to 24 hours. */
      timeoutMs: z.number().int().min(60_000).max(86_400_000).optional(),
      ports: z.array(port).max(10).optional(),
    })
    .parse(req.body)
  const sandbox = await createSandbox(req.user!.id, body)
  res.status(201).json({ data: toSandboxDto(sandbox) })
})

sandboxesRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const { refresh } = z.object({ refresh: z.enum(['true', 'false']).default('false') }).parse(req.query)
  const sandbox = refresh === 'true' ? await refreshSandbox(req.user!.id, id) : await getSandbox(req.user!.id, id)
  res.json({ data: toSandboxDto(sandbox) })
})

/** Whether the sandbox's daemon is connected and, when it is, the health it reports. */
sandboxesRouter.get('/:id/daemon', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const sandbox = await getSandbox(req.user!.id, id)
  const status = daemonStatus(sandbox.id)
  const health = status.connected ? await callDaemon(sandbox.id, 'health', undefined, { timeoutMs: 10_000 }) : null
  res.json({ data: { ...status, health } })
})

sandboxesRouter.get('/:id/preview/:port', async (req, res) => {
  const { id, port: portNumber } = idParam.extend({ port }).parse(req.params)
  res.json({ data: await getSandboxPreviewUrl(req.user!.id, id, portNumber) })
})

sandboxesRouter.delete('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const sandbox = await destroySandbox(req.user!.id, id)
  res.json({ data: toSandboxDto(sandbox) })
})
