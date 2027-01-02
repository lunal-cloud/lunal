import { createHmac } from 'node:crypto'
import express, { Router, type NextFunction, type Request, type Response } from 'express'
import type { Prisma } from '../generated/prisma/client.js'
import { env } from '../config/env.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { pricing, setPrices } from '../services/billing-service.js'
import { reviewStudent, studentDocument } from '../services/student-service.js'
import { auditLog, requireAdminKey } from './auth.js'
import { deleteUserCompletely } from '../services/account-service.js'
import { changeUser, disconnectUserGitHub, type UserChange } from './users.js'

/**
 * Admin API, mounted at /admin/v1 and consumed only by the admin dashboard's
 * server. Accounts (and managing them: license, role, block, onboarding,
 * GitHub, delete), usage counts, the feedback and bug reports people send
 * from the app, students' requests for a free year (with the document they
 * sent to be checked), how many people saw each announcement, and the Self-host plan's prices. Agent runs and sandboxes are
 * anonymous: each person is a stable pseudonym (never an email or name),
 * errors are a fixed category (never their text, which can quote repos, paths
 * or output), and no free text is passed on. Nothing else users store: no
 * credentials, task titles, repos, prompts, messages or output.
 */
export const adminRoutes = Router()

adminRoutes.use(auditLog, requireAdminKey, express.json({ limit: '10kb' }), (_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

const DAY = 24 * 60 * 60_000
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const limitOf = (value: unknown, fallback = 30) => {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? Math.min(n, 200) : fallback
}

/** Rows per UTC day for the last `days` days, as { _id: 'YYYY-MM-DD', count }. */
const perDay = async (table: 'User' | 'Task' | 'TaskMessage', days: number) => {
  const since = new Date(Date.now() - days * DAY)
  // Messages: only the agent's replies (one per run).
  const only = table === 'TaskMessage' ? `AND "role" = 'AGENT'` : ''
  const rows = await prisma.$queryRawUnsafe<Array<{ d: string; n: bigint }>>(
    `SELECT to_char(date_trunc('day', "createdAt" AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS d, count(*) AS n
     FROM "${table}" WHERE "createdAt" >= $1 ${only} GROUP BY 1 ORDER BY 1`,
    since,
  )
  return rows.map((r) => ({ _id: r.d, count: Number(r.n) }))
}

adminRoutes.get('/stats/overview', async (_req, res) => {
  const now = Date.now()
  const since = (days: number) => ({ createdAt: { gte: new Date(now - days * DAY) } })
  const [
    users,
    usersToday,
    users7d,
    blockedUsers,
    tasks,
    tasksRunning,
    tasks7d,
    sandboxesLive,
    credentials,
    github,
    usersByDay,
    tasksByDay,
    feedbackNew,
    licensed,
    onboarded,
    runsByDay,
    runs7d,
    runsFailed7d,
    runTime7d,
    activeUsers7d,
    keysByProvider,
    liveByProvider,
    byCountry,
    students,
    studentsPending,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: since(1) }),
    prisma.user.count({ where: since(7) }),
    prisma.user.count({ where: { blocked: true } }),
    prisma.task.count(),
    prisma.task.count({ where: { status: 'RUNNING' } }),
    prisma.task.count({ where: since(7) }),
    prisma.sandbox.count({ where: { status: { in: ['STARTING', 'RUNNING'] } } }),
    prisma.providerCredential.count(),
    prisma.gitHubConnection.count(),
    perDay('User', 30),
    perDay('Task', 30),
    prisma.feedback.count({ where: { reviewed: false } }),
    prisma.user.count({ where: { selfHostLicensedAt: { not: null } } }),
    prisma.user.count({ where: { onboardedAt: { not: null } } }),
    perDay('TaskMessage', 30),
    prisma.taskMessage.count({ where: { role: 'AGENT', ...since(7) } }),
    prisma.taskMessage.count({ where: { role: 'AGENT', status: 'FAILED', ...since(7) } }),
    prisma.taskMessage.aggregate({
      where: { role: 'AGENT', status: 'DONE', durationMs: { not: null }, ...since(7) },
      _avg: { durationMs: true },
    }),
    prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(DISTINCT t."userId") AS n FROM "TaskMessage" m JOIN "Task" t ON t.id = m."taskId"
      WHERE m."role" = 'USER' AND m."createdAt" >= ${new Date(now - 7 * DAY)}`,
    prisma.providerCredential.groupBy({ by: ['kind', 'provider'], _count: { _all: true } }),
    prisma.sandbox.groupBy({ by: ['provider'], where: { status: { in: ['STARTING', 'RUNNING'] } }, _count: { _all: true } }),
    prisma.user.groupBy({ by: ['country'], where: { country: { not: null } }, _count: { _all: true } }),
    prisma.user.count({ where: { studentUntil: { gt: new Date(now) } } }),
    prisma.studentVerification.count({ where: { status: 'PENDING' } }),
  ])
  const keys = (kind: 'SANDBOX' | 'AGENT') =>
    keysByProvider
      .filter((row) => row.kind === kind)
      .map((row) => ({ provider: row.provider, count: row._count._all }))
      .sort((a, b) => b.count - a.count)
  res.json({
    totals: {
      users,
      blockedUsers,
      tasks,
      tasksRunning,
      sandboxesLive,
      credentials,
      github,
      feedbackNew,
      licensed,
      onboarded,
      /** On a free student year now, and documents waiting to be checked. */
      students,
      studentsPending,
    },
    growth: {
      usersToday,
      users7d,
      tasks7d,
      runs7d,
      runsFailed7d,
      activeUsers7d: Number(activeUsers7d[0]?.n ?? 0),
      avgRunMs7d: Math.round(runTime7d._avg.durationMs ?? 0),
    },
    byDay: { users: usersByDay, tasks: tasksByDay, runs: runsByDay },
    /** Where people sign in from, most first. */
    countries: byCountry.map((row) => ({ country: row.country!, count: row._count._all })).sort((a, b) => b.count - a.count),
    providers: {
      sandboxKeys: keys('SANDBOX'),
      agentKeys: keys('AGENT'),
      liveSandboxes: liveByProvider.map((row) => ({ provider: row.provider, count: row._count._all })).sort((a, b) => b.count - a.count),
    },
  })
})

/** ?q=&filter=all|blocked|admin|licensed|student|unverified&limit=&cursor= : newest first. */
adminRoutes.get('/users', async (req, res) => {
  const q = str(req.query.q)
  const filter = str(req.query.filter)
  const cursor = str(req.query.cursor)
  const limit = limitOf(req.query.limit)
  const where: Prisma.UserWhereInput = {
    ...(q
      ? {
          OR: [
            { email: { contains: q, mode: 'insensitive' } },
            { firstName: { contains: q, mode: 'insensitive' } },
            { lastName: { contains: q, mode: 'insensitive' } },
            { city: { contains: q, mode: 'insensitive' } },
            { country: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
    ...(filter === 'blocked'
      ? { blocked: true }
      : filter === 'admin'
        ? { role: 'ADMIN' }
        : filter === 'licensed'
          ? { selfHostLicensedAt: { not: null } }
          : filter === 'student'
            ? { studentUntil: { gt: new Date() } }
            : filter === 'unverified'
              ? { emailVerified: false }
              : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        email: true,
        emailVerified: true,
        firstName: true,
        lastName: true,
        imageUrl: true,
        role: true,
        blocked: true,
        createdAt: true,
        onboardedAt: true,
        selfHostLicensedAt: true,
        selfHostOrderId: true,
        appleTransactionId: true,
        googlePurchaseToken: true,
        studentUntil: true,
        polarCustomerId: true,
        tiunUserId: true,
        country: true,
        city: true,
        github: { select: { login: true } },
        _count: { select: { tasks: true, credentials: true, sandboxes: true } },
      },
    }),
    prisma.user.count({ where }),
  ])
  const page = rows.slice(0, limit)
  res.json({
    users: page.map(({ github, _count, selfHostOrderId, appleTransactionId, googlePurchaseToken, ...u }) => ({
      ...u,
      /** Bought through Polar, Tiun, the App Store or Google Play (else granted here, or none). */
      licensePaid: selfHostOrderId !== null || u.tiunUserId !== null || appleTransactionId !== null || googlePurchaseToken !== null,
      githubLogin: github?.login ?? null,
      tasks: _count.tasks,
      credentials: _count.credentials,
      sandboxes: _count.sandboxes,
    })),
    total,
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
  })
})

/** Sends an HttpError as { error }; anything else goes on to the error handler. */
const send = (res: Response, error: unknown) => {
  if (error instanceof HttpError) return void res.status(error.status).json({ error: error.message })
  throw error
}

/** { license?: boolean, role?: 'USER' | 'ADMIN', blocked?: boolean, resetOnboarding?: true } */
adminRoutes.patch('/users/:id', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const change: UserChange = {}
  if (body.license !== undefined) {
    if (typeof body.license !== 'boolean') return void res.status(400).json({ error: 'license must be a boolean' })
    change.license = body.license
  }
  if (body.role !== undefined) {
    if (body.role !== 'USER' && body.role !== 'ADMIN') return void res.status(400).json({ error: 'role must be USER or ADMIN' })
    change.role = body.role
  }
  if (body.blocked !== undefined) {
    if (typeof body.blocked !== 'boolean') return void res.status(400).json({ error: 'blocked must be a boolean' })
    change.blocked = body.blocked
  }
  if (body.resetOnboarding === true) change.resetOnboarding = true
  if (!Object.keys(change).length) return void res.status(400).json({ error: 'Nothing to change' })
  try {
    await changeUser(String(req.params.id), change)
    res.json({ ok: true })
  } catch (error) {
    send(res, error)
  }
})

/** Unlinks their GitHub account and revokes Lunal's access to it. */
adminRoutes.delete('/users/:id/github', async (req, res) => {
  try {
    await disconnectUserGitHub(String(req.params.id))
    res.json({ ok: true })
  } catch (error) {
    send(res, error)
  }
})

/** Deletes the account and everything it has, its sign-in included. */
adminRoutes.delete('/users/:id', async (req, res) => {
  try {
    res.json({ ok: true, ...(await deleteUserCompletely(String(req.params.id))) })
  } catch (error) {
    send(res, error)
  }
})

/** ?q=&status=new|reviewed|all&type=feedback|bug&limit=&cursor= : newest first. */
adminRoutes.get('/feedback', async (req, res) => {
  const q = str(req.query.q)
  const status = str(req.query.status)
  const type = str(req.query.type)
  const cursor = str(req.query.cursor)
  const limit = limitOf(req.query.limit)
  const where: Prisma.FeedbackWhereInput = {
    ...(status === 'new' ? { reviewed: false } : status === 'reviewed' ? { reviewed: true } : {}),
    ...(type === 'bug' ? { kind: 'BUG' } : type === 'feedback' ? { kind: 'FEEDBACK' } : {}),
    ...(q
      ? {
          OR: [{ message: { contains: q, mode: 'insensitive' } }, { user: { email: { contains: q, mode: 'insensitive' } } }],
        }
      : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.feedback.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        kind: true,
        message: true,
        page: true,
        userAgent: true,
        reviewed: true,
        createdAt: true,
        user: { select: { id: true, email: true, firstName: true, lastName: true, imageUrl: true } },
      },
    }),
    prisma.feedback.count({ where }),
  ])
  const page = rows.slice(0, limit)
  res.json({ feedback: page, total, nextCursor: rows.length > limit ? page[page.length - 1]!.id : null })
})

/** { reviewed: boolean } */
adminRoutes.patch('/feedback/:id', async (req, res) => {
  const reviewed = (req.body as { reviewed?: unknown } | undefined)?.reviewed
  if (typeof reviewed !== 'boolean') return void res.status(400).json({ error: 'reviewed must be a boolean' })
  const { count } = await prisma.feedback.updateMany({ where: { id: String(req.params.id) }, data: { reviewed } })
  if (!count) return void res.status(404).json({ error: 'Not found' })
  res.json({ ok: true })
})

adminRoutes.delete('/feedback/:id', async (req, res) => {
  const { count } = await prisma.feedback.deleteMany({ where: { id: String(req.params.id) } })
  if (!count) return void res.status(404).json({ error: 'Not found' })
  res.json({ ok: true })
})

// --- Students ---

const STUDENT_STATUS = { pending: 'PENDING', approved: 'APPROVED', rejected: 'REJECTED', revoked: 'REVOKED' } as const

/** ?q=&status=pending|approved|rejected|revoked|all&limit=&cursor= : every request, newest first. */
adminRoutes.get('/students', async (req, res) => {
  const q = str(req.query.q)
  const status = STUDENT_STATUS[str(req.query.status) as keyof typeof STUDENT_STATUS]
  const cursor = str(req.query.cursor)
  const limit = limitOf(req.query.limit)
  const contains = { contains: q, mode: 'insensitive' } as const
  const where: Prisma.StudentVerificationWhereInput = {
    ...(status && { status }),
    ...(q && {
      OR: [
        { school: contains },
        { schoolEmail: contains },
        { user: { OR: [{ email: contains }, { firstName: contains }, { lastName: contains }] } },
      ],
    }),
  }
  const [rows, total] = await Promise.all([
    prisma.studentVerification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        method: true,
        status: true,
        school: true,
        schoolEmail: true,
        documentType: true,
        reason: true,
        reviewedAt: true,
        expiresAt: true,
        createdAt: true,
        user: { select: { id: true, email: true, firstName: true, lastName: true, imageUrl: true, studentUntil: true } },
      },
    }),
    prisma.studentVerification.count({ where }),
  ])
  const page = rows.slice(0, limit)
  res.json({ students: page, total, nextCursor: rows.length > limit ? page[page.length - 1]!.id : null })
})

/** { status: 'APPROVED' | 'REJECTED' | 'REVOKED', reason?: string }: the reason is shown to them. */
adminRoutes.patch('/students/:id', async (req, res) => {
  const body = (req.body ?? {}) as { status?: unknown; reason?: unknown }
  if (body.status !== 'APPROVED' && body.status !== 'REJECTED' && body.status !== 'REVOKED') {
    return void res.status(400).json({ error: 'status must be APPROVED, REJECTED or REVOKED' })
  }
  try {
    const row = await reviewStudent(String(req.params.id), { status: body.status, reason: str(body.reason).slice(0, 500) || null })
    res.json({ ok: true, status: row.status, reviewedAt: row.reviewedAt, expiresAt: row.expiresAt })
  } catch (error) {
    send(res, error)
  }
})

/** The ID or letter they sent. */
adminRoutes.get('/students/:id/document', async (req, res) => {
  const document = await studentDocument(String(req.params.id))
  if (!document) return void res.status(404).json({ error: 'No document' })
  res.set({ 'Content-Type': document.type, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' })
  res.send(document.bytes)
})

// --- Agent runs ---

/**
 * A stable stand-in for a person on the anonymous pages: the same for all
 * their runs and sandboxes, and no way back to them. Keyed with a server
 * secret the dashboard doesn't have, so user ids from /users can't be matched
 * to it.
 */
const pseudonym = (userId: string) =>
  `user-${createHmac('sha256', `admin-pseudonym:${env.CREDENTIALS_ENCRYPTION_KEY}`).update(userId).digest('hex').slice(0, 8)}`

/**
 * What kind of failure an error is, from its text, which itself never leaves:
 * it can quote repo names, paths, script or agent output.
 */
const ERROR_KINDS: [RegExp, string][] = [
  [/daemon/i, 'Daemon couldn’t start'],
  [/stopped|cancell?ed/i, 'Stopped'],
  [/setup script|update script|script_/i, 'Environment script failed'],
  [/credential|api key|\bkey\b|unauthori[sz]ed|forbidden|\b40[13]\b|sign in|log ?in/i, 'Key or sign-in problem'],
  [/limit|quota|rate|credits?|usage|billing|license/i, 'Limit or plan'],
  [/timed? ?out|timeout/i, 'Timed out'],
  [/clone|github|repositor|branch|push/i, 'Git or GitHub'],
  [/sandbox|provider|snapshot|restore/i, 'Sandbox problem'],
  [/agent|couldn.t finish|model/i, 'Agent failed'],
]
const errorKind = (error: string | null) => (error ? (ERROR_KINDS.find(([pattern]) => pattern.test(error))?.[1] ?? 'Other error') : null)

/**
 * The runs an agent did: those of chats with one of its keys, or of chats without a key of
 * their own in tasks with one. Runs whose key was deleted are no agent's.
 */
const ranWithAgent = async (agent: string): Promise<Prisma.TaskMessageWhereInput> => {
  const keys = await prisma.providerCredential.findMany({ where: { kind: 'AGENT', provider: agent }, select: { id: true } })
  const agentCredentialId = { in: keys.map((key) => key.id) }
  return { OR: [{ chat: { agentCredentialId } }, { chat: { agentCredentialId: null }, task: { agentCredentialId } }] }
}

/** ?status=all|failed|running|done&agent=&limit=&cursor= : newest first. Anonymous. */
adminRoutes.get('/runs', async (req, res) => {
  const status = str(req.query.status)
  const agent = str(req.query.agent)
  const cursor = str(req.query.cursor)
  const limit = limitOf(req.query.limit)
  const where: Prisma.TaskMessageWhereInput = {
    role: 'AGENT',
    ...(status === 'failed'
      ? { status: 'FAILED' }
      : status === 'running'
        ? { status: 'RUNNING' }
        : status === 'done'
          ? { status: 'DONE' }
          : {}),
    ...(agent ? await ranWithAgent(agent) : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.taskMessage.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        status: true,
        error: true,
        durationMs: true,
        createdAt: true,
        chat: { select: { model: true, agentCredentialId: true } },
        task: { select: { userId: true, model: true, agentCredentialId: true, sandboxCredentialId: true } },
      },
    }),
    prisma.taskMessage.count({ where }),
  ])
  const page = rows.slice(0, limit)
  // Which agent and sandbox provider each ran on (the keys' providers, never the keys).
  const ids = [...new Set(page.flatMap((row) => [row.chat.agentCredentialId ?? row.task.agentCredentialId, row.task.sandboxCredentialId]))]
  const providers = new Map(
    (await prisma.providerCredential.findMany({ where: { id: { in: ids } }, select: { id: true, provider: true } })).map((c) => [
      c.id,
      c.provider,
    ]),
  )
  res.json({
    runs: page.map((row) => ({
      id: row.id,
      status: row.status,
      errorKind: row.status === 'FAILED' ? (errorKind(row.error) ?? 'Other error') : null,
      durationMs: row.durationMs,
      createdAt: row.createdAt,
      agent: providers.get(row.chat.agentCredentialId ?? row.task.agentCredentialId) ?? null,
      model: row.chat.agentCredentialId ? row.chat.model : (row.chat.model ?? row.task.model),
      sandbox: providers.get(row.task.sandboxCredentialId) ?? null,
      user: pseudonym(row.task.userId),
    })),
    total,
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
  })
})

// --- Sandboxes ---

const LIVE = ['STARTING', 'RUNNING', 'STOPPED'] as const

/** ?status=live|running|stopped|error|all&provider=&limit=&cursor= : newest first. Anonymous. */
adminRoutes.get('/sandboxes', async (req, res) => {
  const status = str(req.query.status) || 'live'
  const provider = str(req.query.provider)
  const cursor = str(req.query.cursor)
  const limit = limitOf(req.query.limit)
  const where: Prisma.SandboxWhereInput = {
    ...(status === 'live'
      ? { status: { in: [...LIVE] } }
      : status === 'running'
        ? { status: { in: ['STARTING', 'RUNNING'] } }
        : status === 'stopped'
          ? { status: 'STOPPED' }
          : status === 'error'
            ? { status: 'ERROR' }
            : {}),
    ...(provider ? { provider } : {}),
  }
  const [rows, total, byProvider] = await Promise.all([
    prisma.sandbox.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        provider: true,
        status: true,
        pauseWhenIdle: true,
        lastActiveAt: true,
        expiresAt: true,
        lastError: true,
        createdAt: true,
        terminatedAt: true,
        userId: true,
        _count: { select: { tasks: true } },
      },
    }),
    prisma.sandbox.count({ where }),
    prisma.sandbox.groupBy({ by: ['provider'], where: { status: { in: [...LIVE] } }, _count: { _all: true } }),
  ])
  const page = rows.slice(0, limit)
  res.json({
    sandboxes: page.map(({ _count, lastError, userId, ...row }) => ({
      ...row,
      errorKind: errorKind(lastError),
      tasks: _count.tasks,
      user: pseudonym(userId),
    })),
    total,
    providers: byProvider.map((row) => ({ provider: row.provider, count: row._count._all })).sort((a, b) => b.count - a.count),
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
  })
})

// --- Onboarding ---

/** The choices the app offers (web OnboardingScreen's SOURCES). Anything else was typed under "Other" and is counted as that, unread. */
const SOURCES = new Set(['X (Twitter)', 'YouTube', 'Reddit', 'Hacker News', 'Google search', 'An AI assistant', 'A friend or colleague'])

/** Answers to "Where did you hear about Lunal?": { total, counts, sources }, most first. */
adminRoutes.get('/onboarding/source-stats', async (_req, res) => {
  const rows = await prisma.user.groupBy({ by: ['heardFrom'], where: { heardFrom: { not: null } }, _count: { _all: true } })
  const counts: Record<string, number> = {}
  for (const row of rows) {
    const source = SOURCES.has(row.heardFrom!) ? row.heardFrom! : 'Other'
    counts[source] = (counts[source] ?? 0) + row._count._all
  }
  const sources = Object.keys(counts).sort((a, b) => counts[b]! - counts[a]!)
  res.json({ total: rows.reduce((n, row) => n + row._count._all, 0), counts, sources })
})

// --- Announcements: the web app's cards ---

/** How many people saw each card, pressed its button and closed it: { announcements: [{ id, saw, clicked, dismissed, firstSeenAt }] }, newest first. */
adminRoutes.get('/announcements', async (_req, res) => {
  const rows = await prisma.announcementView.groupBy({
    by: ['announcementId'],
    _count: { _all: true, clickedAt: true, dismissedAt: true },
    _min: { firstSeenAt: true },
    orderBy: { _min: { firstSeenAt: 'desc' } },
  })
  res.json({
    announcements: rows.map((row) => ({
      id: row.announcementId,
      saw: row._count._all,
      clicked: row._count.clickedAt,
      dismissed: row._count.dismissedAt,
      firstSeenAt: row._min.firstSeenAt,
    })),
  })
})

// --- Pricing: the Self-host plan ---

const cents = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000 ? (value as number) : null

/** { pricing: { enabled, currency, licenseCents, originalCents, tiun } }: the charged price (Polar's), the crossed-out one, and Tiun's own price. */
adminRoutes.get('/pricing', async (_req, res) => {
  res.json({ pricing: await pricing() })
})

/** { licenseCents, originalCents }: originalCents 0 for no crossed-out price. Tiun's price is changed in Tiun's dashboard. */
adminRoutes.put('/pricing', async (req, res) => {
  const body = (req.body ?? {}) as { licenseCents?: unknown; originalCents?: unknown }
  const licenseCents = cents(body.licenseCents)
  const originalCents = cents(body.originalCents)
  if (licenseCents === null || licenseCents < 100) return void res.status(400).json({ error: 'The price must be at least $1.00' })
  if (originalCents === null) return void res.status(400).json({ error: 'originalCents must be a whole number of cents' })
  if (originalCents && originalCents <= licenseCents) {
    return void res.status(400).json({ error: 'The original price must be higher than the current price (or 0 for none)' })
  }
  try {
    res.json({ pricing: await setPrices({ licenseCents, originalCents }) })
  } catch (error) {
    if (error instanceof HttpError) return void res.status(error.status).json({ error: error.message })
    throw error
  }
})

adminRoutes.use((_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

adminRoutes.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[admin] error:', err)
  res.status(500).json({ error: 'Server error' })
})
