import { randomUUID } from 'node:crypto'
import { slackEnabled } from '../config/env.js'
import type { Prisma, SlackDelivery } from '../generated/prisma/client.js'
import { decrypt, encrypt } from '../lib/crypto.js'
import { prisma } from '../lib/prisma.js'
import { SlackError } from '../lib/slack-client.js'

const LEASE_MS = 60_000
const RECEIPT_MS = 7 * 86_400_000
const WORK_MS = 30 * 60_000
const MAX_ATTEMPTS = 8

type JobKind = 'event' | 'interaction' | 'card' | 'pull_requests'
type Handler = (kind: JobKind, body: unknown) => Promise<void>
let wake: (() => void) | undefined

export class SlackPostUncertain extends Error {}

/** Active daemon operations can only be issued by the core connected to that daemon. */
export class SlackDaemonNotLocal extends Error {}

export const enqueueSlackDelivery = async (
  kind: JobKind,
  key: string,
  scope: string,
  payload: unknown,
  options: { coalesce?: boolean; availableAt?: Date } = {},
  db: Pick<Prisma.TransactionClient, 'slackDelivery' | '$executeRaw'> = prisma,
) => {
  if (!slackEnabled) return
  const body = encrypt(JSON.stringify(payload), `slack-delivery:${key}`)
  const availableAt = options.availableAt ?? new Date()
  if (options.coalesce) {
    await db.$executeRaw`
      INSERT INTO "SlackDelivery" ("key", "kind", "scope", "body", "availableAt")
      VALUES (${key}, ${kind}, ${scope}, ${body}, ${availableAt})
      ON CONFLICT ("key") DO UPDATE SET
        "body" = EXCLUDED."body",
        "availableAt" = CASE WHEN "SlackDelivery"."result" = 'retry'
          THEN GREATEST("SlackDelivery"."availableAt", EXCLUDED."availableAt")
          ELSE EXCLUDED."availableAt" END,
        "result" = CASE WHEN "SlackDelivery"."result" = 'retry' THEN 'retry' ELSE NULL END,
        "finishedAt" = NULL,
        "revision" = "SlackDelivery"."revision" + 1
    `
  } else {
    await db.slackDelivery.createMany({ data: { key, kind, scope, body, availableAt }, skipDuplicates: true })
  }
  wake?.()
}

const claim = async () => {
  const leaseId = randomUUID()
  const [job] = await prisma.$queryRaw<SlackDelivery[]>`
    WITH candidate AS (
      SELECT job."key"
      FROM "SlackDelivery" job
      WHERE job."finishedAt" IS NULL AND job."availableAt" <= NOW()
        AND (job."leaseUntil" IS NULL OR job."leaseUntil" <= NOW())
        AND NOT EXISTS (
          SELECT 1 FROM "SlackDelivery" earlier
          WHERE earlier."scope" = job."scope" AND earlier."finishedAt" IS NULL
            AND (earlier."createdAt", earlier."key") < (job."createdAt", job."key")
        )
      ORDER BY job."availableAt", job."createdAt", job."key"
      LIMIT 1 FOR UPDATE OF job SKIP LOCKED
    )
    UPDATE "SlackDelivery" AS job
    SET "leaseId" = ${leaseId}, "leaseUntil" = NOW() + ${LEASE_MS} * INTERVAL '1 millisecond',
        "attempts" = job."attempts" + 1
    FROM candidate WHERE job."key" = candidate."key" RETURNING job.*
  `
  return job
}

export const processSlackDelivery = async (handle: Handler) => {
  if (!slackEnabled) return false
  const job = await claim()
  if (!job) return false
  const lease = { key: job.key, leaseId: job.leaseId }
  const heartbeat = setInterval(() => {
    void prisma.slackDelivery.updateMany({ where: lease, data: { leaseUntil: new Date(Date.now() + LEASE_MS) } }).catch(() => {})
  }, LEASE_MS / 3).unref()

  let result = 'sent'
  let availableAt: Date | undefined
  let defer = false
  try {
    if (!job.body || (job.kind !== 'card' && job.kind !== 'pull_requests' && Date.now() - job.createdAt.getTime() > WORK_MS)) {
      result = 'expired'
    } else {
      await handle(job.kind as JobKind, JSON.parse(decrypt(job.body, `slack-delivery:${job.key}`)))
    }
  } catch (error) {
    defer = error instanceof SlackDaemonNotLocal
    const permanent = error instanceof SlackPostUncertain || (error instanceof SlackError && error.status < 500 && error.status !== 429)
    if (defer) {
      availableAt = new Date(Date.now() + 750 + Math.random() * 750)
    } else if (!permanent && job.attempts < MAX_ATTEMPTS) {
      const backoff = Math.min(300, 2 ** job.attempts)
      const retryAfter = error instanceof SlackError ? (error.retryAfterSec ?? 0) : 0
      availableAt = new Date(Date.now() + Math.min(86_400, Math.max(backoff, retryAfter)) * 1000)
    }
    result = error instanceof SlackPostUncertain ? 'uncertain' : availableAt ? 'retry' : 'failed'
    if (!defer)
      console.warn('[slack delivery]', { kind: job.kind, result, attempt: job.attempts, ageMs: Date.now() - job.createdAt.getTime() })
  } finally {
    clearInterval(heartbeat)
  }
  const settled = await prisma.slackDelivery.updateMany({
    where: { ...lease, revision: job.revision },
    data: availableAt
      ? { availableAt, leaseId: null, leaseUntil: null, result, ...(defer && { attempts: { decrement: 1 } }) }
      : { finishedAt: new Date(), body: null, leaseId: null, leaseUntil: null, result, attempts: 0 },
  })
  // A newer projection was queued while the worker rendered this one. Preserve its body
  // and any provider cooldown reported by the current attempt.
  if (!settled.count) {
    await prisma.slackDelivery.updateMany({
      where: lease,
      data: { leaseId: null, leaseUntil: null, attempts: 0, ...(availableAt && { availableAt }) },
    })
  }
  return true
}

export const startSlackDeliveryWorker = (handle: Handler) => {
  if (!slackEnabled) return () => {}
  let running = false
  let stopped = false
  let pruneAt = 0
  const drain = async () => {
    if (running || stopped) return
    running = true
    try {
      for (let batch = 0; !stopped && batch < 16; batch++) {
        if (!(await processSlackDelivery(handle))) break
      }
      if (Date.now() >= pruneAt) {
        await prisma.slackDelivery.deleteMany({ where: { finishedAt: { lt: new Date(Date.now() - RECEIPT_MS) } } })
        pruneAt = Date.now() + 3600_000
      }
    } catch {
      console.warn('[slack delivery] worker database operation failed')
    } finally {
      running = false
    }
  }
  const tick = () => void drain()
  wake = tick
  const timer = setInterval(tick, 750).unref()
  tick()
  return () => {
    stopped = true
    if (wake === tick) wake = undefined
    clearInterval(timer)
  }
}
