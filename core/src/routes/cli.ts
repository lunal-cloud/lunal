import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { requireAuth, requireBrowser } from '../middleware/auth.js'
import {
  answerCliLogin,
  claimCliLogin,
  endCliSessions,
  getCliLogin,
  listCliSessions,
  startCliLogin,
} from '../services/cli-session-service.js'

/** Signing in from a terminal: see cli-session-service. */
export const cliRouter = Router()

const limit = (max: number) => rateLimit({ windowMs: 15 * 60_000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false })

// --- The terminal, not signed in yet ---

cliRouter.post('/login', limit(20), async (req, res) => {
  // Shown on the page that lets it in: one plain line.
  const name = z.string().transform(
    (text) =>
      text
        .replace(/[^\p{L}\p{N}\p{P}\p{S} ]/gu, '')
        .trim()
        .slice(0, 80) || 'A terminal',
  )
  const body = z.object({ name }).parse(req.body)
  res.status(201).json({ data: await startCliLogin(body.name) })
})

/** How long a terminal's question is held open for the answer, so it's in the moment they allow it. */
const HOLD_MS = 25_000
const LOOK_MS = 1000

/** The terminal's token once it's let in; `{ token: null }` after a while without an answer, to ask again. */
cliRouter.post('/token', limit(100), async (req, res) => {
  const { secret } = z.object({ secret: z.string().min(20).max(100) }).parse(req.body)
  let open = true
  res.on('close', () => (open = false))
  const until = Date.now() + HOLD_MS
  let token = await claimCliLogin(secret)
  while (!token && open && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
    if (open) token = await claimCliLogin(secret)
  }
  res.set('Cache-Control', 'no-store')
  res.json({ data: { token } })
})

// --- Signed in ---

cliRouter.use(requireAuth)

/** The terminal signs itself out. */
cliRouter.delete('/session', async (req, res) => {
  if (req.cliSessionId) await endCliSessions(req.user!.id, req.cliSessionId)
  res.status(204).end()
})

cliRouter.use(requireBrowser)

const codeField = z.object({ code: z.string().min(8).max(20) })

cliRouter.get('/login', limit(60), async (req, res) => {
  res.json({ data: await getCliLogin(codeField.parse(req.query).code) })
})

cliRouter.post('/login/answer', limit(60), async (req, res) => {
  const { code, allow } = codeField.extend({ allow: z.boolean() }).parse(req.body)
  await answerCliLogin(req.user!.id, code, allow)
  res.status(204).end()
})

cliRouter.get('/sessions', async (req, res) => {
  res.json({ data: await listCliSessions(req.user!.id) })
})

cliRouter.delete('/sessions', async (req, res) => {
  await endCliSessions(req.user!.id)
  res.status(204).end()
})

cliRouter.delete('/sessions/:id', async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params)
  await endCliSessions(req.user!.id, id)
  res.status(204).end()
})
