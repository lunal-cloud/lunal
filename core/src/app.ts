import { clerkMiddleware } from '@clerk/express'
import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import { clerkEnabled, env } from './config/env.js'
import { clerk } from './lib/clerk.js'
import { clerkPartiesFor, isAllowedOrigin } from './lib/origins.js'
import { adminRoutes } from './admin/index.js'
import { errorHandler, notFound } from './middleware/error.js'
import { limitByAccount, limitByAddress } from './middleware/rate-limit.js'
import { authRouter } from './routes/auth.js'
import { catalogRouter } from './routes/catalog.js'
import { credentialsRouter } from './routes/credentials.js'
import { githubRouter } from './routes/github.js'
import { slackRouter } from './routes/slack.js'
import { sandboxesRouter } from './routes/sandboxes.js'
import { environmentsRouter } from './routes/environments.js'
import { feedbackRouter } from './routes/feedback.js'
import { settingsRouter } from './routes/settings.js'
import { tasksRouter } from './routes/tasks.js'
import { webhooksRouter } from './routes/webhooks.js'
import { slackWebhooksRouter } from './routes/slack-webhooks.js'
import { billingRouter } from './routes/billing.js'
import { studentRouter } from './routes/student.js'
import { devtoolsRouter } from './services/devtools-service.js'
import { daemonBinaryRouter } from './services/daemon-binary.js'
import { sandboxGitRouter } from './routes/sandbox-git.js'
import { handlePreviewRequest } from './services/preview-gateway.js'

export const app = express()

app.set('trust proxy', env.TRUST_PROXY)
// Admin API for the admin dashboard's server: server-to-server, bearer key, no CORS.
app.use('/admin/v1', adminRoutes)
// Task previews on their own *.preview hosts: forwarded to the sandbox through its daemon.
app.use((req, res, next) => {
  if (!handlePreviewRequest(req, res)) next()
})
// Preview DevTools: Chii's front end (hundreds of files, inline scripts, framed
// by the web app) and the list of pages. Ahead of helmet, CORS and the API
// rate limit, with its own headers.
app.use('/api/devtools', devtoolsRouter)
app.use(helmet())
app.use(
  cors({
    origin: (origin, done) => done(null, !origin || isAllowedOrigin(origin)),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  }),
)

// Daemon binaries for sandboxes, behind each sandbox's own token: no CORS, no session.
app.use('/daemon', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }), daemonBinaryRouter)

// git's GitHub logins for a sandbox, behind its own token: no CORS, no session.
app.use('/sandbox-git', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false }), sandboxGitRouter)

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' })
})

// Server-to-server (Slack HMAC signature verification on raw bytes), mounted before express.json().
app.use(
  '/api/webhooks/slack',
  rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false }),
  slackWebhooksRouter,
)

// Server-to-server (Svix), so it skips the API limiter and Clerk session auth.
app.use('/api/webhooks', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false }), webhooksRouter)

const json = express.json({ limit: '100kb' })
// Saving an edited file (up to 1 MB of text) is the one large body.
const fileJson = express.json({ limit: '2mb' })
const isFileSave = (req: express.Request) => req.method === 'PUT' && /^\/tasks\/[^/]+\/files\/content$/.test(req.path)
// A prompt can carry files (10 MB, as base64).
const promptJson = express.json({ limit: '15mb' })
const isPrompt = (req: express.Request) => req.method === 'POST' && /^\/tasks(\/[^/]+\/messages)?\/?$/.test(req.path)
const readBody: express.RequestHandler = (req, res, next) => (isFileSave(req) ? fileJson : isPrompt(req) ? promptJson : json)(req, res, next)

app.use(
  '/api',
  limitByAddress(),
  clerkEnabled
    ? clerkMiddleware((req) => ({
        clerkClient: clerk,
        // Rejects tokens minted for any other origin (the `azp` claim). Native
        // apps send no Origin: requireAuth checks their claim instead.
        authorizedParties: clerkPartiesFor(req.headers.origin),
      }))
    : // No Clerk keys: everything past this point needs a session, so say so plainly.
      (_req: express.Request, res: express.Response) => {
        res.status(503).json({ error: { code: 'auth_unavailable', message: 'Sign-in is not configured on this server.' } })
      },
  limitByAccount(),
  // Bodies last: up to 15 MB of JSON, only read for a request within its limits.
  readBody,
)

app.use('/api/auth', authRouter)
app.use('/api', catalogRouter)
app.use('/api/credentials', credentialsRouter)
app.use('/api/github', githubRouter)
app.use('/api/slack', slackRouter)
app.use('/api/sandboxes', sandboxesRouter)
app.use('/api/settings', settingsRouter)
app.use('/api/tasks', tasksRouter)
app.use('/api/environments', environmentsRouter)
app.use('/api/feedback', feedbackRouter)
app.use('/api/billing', billingRouter)
app.use('/api/student', studentRouter)

app.use(notFound)
app.use(errorHandler)
