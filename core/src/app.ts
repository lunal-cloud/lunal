import { clerkMiddleware } from '@clerk/express'
import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import { clerkEnabled, env } from './config/env.js'
import { clerk } from './lib/clerk.js'
import { clerkPartiesFor, isAllowedOrigin } from './lib/origins.js'
import { adminRoutes } from './admin/index.js'
import { bodyLimitFor, configBodyLimitFor, FILE_LIMIT, JSON_LIMIT, PROMPT_LIMIT } from './middleware/body-limit.js'
import { errorHandler, notFound } from './middleware/error.js'
import { announcementsRouter } from './routes/announcements.js'
import { authRouter } from './routes/auth.js'
import { catalogRouter } from './routes/catalog.js'
import { cliRouter } from './routes/cli.js'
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
import { cliTokenOf } from './services/cli-session-service.js'

const skipForCli =
  (middleware: express.RequestHandler): express.RequestHandler =>
  (req, res, next) =>
    cliTokenOf(req.headers.authorization) ? next() : middleware(req, res, next)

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

const parsers = new Map([
  [JSON_LIMIT, express.json({ limit: JSON_LIMIT })],
  [FILE_LIMIT, express.json({ limit: FILE_LIMIT })],
  [PROMPT_LIMIT, express.json({ limit: PROMPT_LIMIT })],
])

app.use(
  '/api',
  rateLimit({ windowMs: 15 * 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }),
  (req, res, next) => {
    // Config writes are parsed by their router after auth, with their larger limit and no inflate.
    if (configBodyLimitFor(req)) return next()
    parsers.get(bodyLimitFor(req))!(req, res, next)
  },
  clerkEnabled
    ? // A terminal's token isn't Clerk's: requireAuth looks it up.
      skipForCli(
        clerkMiddleware((req) => ({
          clerkClient: clerk,
          // Rejects tokens minted for any other origin (the `azp` claim). Native
          // apps are let through here: requireAuth checks their claim instead.
          authorizedParties: clerkPartiesFor(req.headers.origin),
        })),
      )
    : // No Clerk keys: everything past this point needs a session, so say so plainly.
      (_req: express.Request, res: express.Response) => {
        res.status(503).json({ error: { code: 'auth_unavailable', message: 'Sign-in is not configured on this server.' } })
      },
)

app.use('/api/auth', authRouter)
app.use('/api/cli', cliRouter)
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
app.use('/api/announcements', announcementsRouter)

app.use(notFound)
app.use(errorHandler)
