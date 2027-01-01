import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import {
  completeGitHubConnection,
  createRepo,
  disconnectGitHub,
  getGitHubStatus,
  listBranches,
  listRepos,
  REPO_NAME_PATTERN,
} from '../services/github-service.js'

export const githubRouter = Router()
githubRouter.use(requireAuth)

/** Connection state, installations, and fresh connect/install URLs (each with a signed state). */
githubRouter.get('/', async (req, res) => {
  res.json({ data: await getGitHubStatus(req.user!.id) })
})

/**
 * Called by the web app's /github/callback page with what GitHub redirected
 * back with (after OAuth, or after installing the app).
 */
githubRouter.post('/callback', async (req, res) => {
  const { code, state } = z.object({ code: z.string().min(1).max(512), state: z.string().min(1).max(1024) }).parse(req.body)
  await completeGitHubConnection(req.user!.id, code, state)
  res.json({ data: await getGitHubStatus(req.user!.id) })
})

githubRouter.delete('/', async (req, res) => {
  await disconnectGitHub(req.user!.id)
  res.status(204).end()
})

githubRouter.get('/repos', async (req, res) => {
  res.json({ data: await listRepos(req.user!.id) })
})

/** Makes a repo on GitHub: in the user's account, or an organization the app is installed on. */
githubRouter.post(
  '/repos',
  rateLimit({ windowMs: 60 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (req, res) => {
    const body = z
      .object({
        owner: z.string().regex(/^[A-Za-z0-9-]{1,39}$/, 'Invalid owner.'),
        name: z.string().regex(REPO_NAME_PATTERN, 'Use letters, numbers, dashes, dots and underscores.'),
        private: z.boolean(),
      })
      .parse(req.body)
    res.status(201).json({ data: await createRepo(req.user!.id, body) })
  },
)

/** A repo's branches, its default first: ?repo=owner/name. */
githubRouter.get('/branches', async (req, res) => {
  const { repo } = z.object({ repo: z.string().min(3).max(141) }).parse(req.query)
  res.json({ data: await listBranches(req.user!.id, repo) })
})
