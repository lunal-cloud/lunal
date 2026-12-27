import { getAuth } from '@clerk/express'
import type { Request } from 'express'
import { rateLimit } from 'express-rate-limit'

/*
 * The API's rate limits, in two steps. By address first, before a body is
 * read: loose, as an office or a phone network shares one. Then by account,
 * once the session is known, still ahead of the body, so a request over its
 * limit is turned away without its JSON being read.
 *
 * The app polls while an agent works (a task about once a second while its
 * sandbox gets ready, and the thread list), so reads have a budget of their
 * own: however much a few open tabs poll, Stop, Send and Save still go through.
 */

const WINDOW_MS = 15 * 60_000

export const API_LIMITS = {
  /** Every request from one address, signed in or not. */
  address: 12_000,
  /** One account's reads: a few tabs, each on a task that's getting ready (75 a minute). */
  reads: 4_000,
  /** One account's changes. */
  writes: 600,
  /** Requests without a session, by address. */
  signedOut: 300,
}

const isRead = (req: Request) => req.method === 'GET' || req.method === 'HEAD'

const sessionUser = (req: Request) => {
  const auth = getAuth(req, { acceptsToken: 'session_token' })
  return auth.isAuthenticated ? auth.userId : null
}

const options = { windowMs: WINDOW_MS, standardHeaders: 'draft-8', legacyHeaders: false } as const

/** By address, ahead of everything else under /api. */
export const limitByAddress = (limits = API_LIMITS) => rateLimit({ ...options, limit: limits.address })

/**
 * After Clerk has read the session (`userOf` says whose it is): by account, or
 * by address without one. Two limiters, so addresses keep the library's own
 * key, with its IPv6 and proxy checks.
 */
export const limitByAccount = (limits = API_LIMITS, userOf: (req: Request) => string | null = sessionUser) => [
  rateLimit({ ...options, limit: limits.signedOut, skip: (req) => userOf(req) !== null }),
  rateLimit({
    ...options,
    limit: (req) => (isRead(req) ? limits.reads : limits.writes),
    skip: (req) => userOf(req) === null,
    keyGenerator: (req) => `${isRead(req) ? 'read' : 'write'}:${userOf(req)}`,
  }),
]
