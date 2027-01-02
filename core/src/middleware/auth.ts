import { getAuth } from '@clerk/express'
import type { NextFunction, Request, Response } from 'express'
import type { Role, User } from '../generated/prisma/client.js'
import { forbidden, unauthorized } from '../lib/http-error.js'
import { isAzpAllowedFrom } from '../lib/origins.js'
import { cliSession, cliTokenOf } from '../services/cli-session-service.js'
import { getOrProvisionUser, refreshLocation } from '../services/user-service.js'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User
      sessionId?: string
      /** Signed in from a terminal (`lunal`), with this session of its own. */
      cliSessionId?: string
    }
  }
}

/** Whether this account may use Lunal now. */
const checkUser = (user: User) => {
  if (user.blocked) throw forbidden('account_blocked', 'This account has been blocked.')
  if (!user.emailVerified) throw forbidden('email_unverified', 'Verify your email to continue.')
}

/**
 * Requires a terminal's own token (`lunal`), or a valid Clerk session token (signature, expiry and `azp` are
 * checked by clerkMiddleware, or here for native apps),
 * then loads the local user and enforces app-level access rules.
 */
export const requireAuth = async (req: Request, _res: Response, next: NextFunction) => {
  const cliToken = cliTokenOf(req.headers.authorization)
  if (cliToken) {
    const session = await cliSession(cliToken)
    if (!session) throw unauthorized('This terminal was signed out. Run `lunal login` to sign in again.')
    checkUser(session.user)
    req.user = session.user
    req.cliSessionId = session.id
    return next()
  }

  const auth = getAuth(req, { acceptsToken: 'session_token' })
  if (!auth.isAuthenticated) throw unauthorized()
  if (!isAzpAllowedFrom(auth.sessionClaims.azp, req.headers.origin)) throw unauthorized()

  const user = await getOrProvisionUser(auth.userId)
  if (!user) throw unauthorized()
  checkUser(user)

  req.user = user
  req.sessionId = auth.sessionId
  // Where they're signing in from, for the admin dashboard (about once a day).
  refreshLocation(user, auth.sessionId)
  next()
}

/** For what a terminal may not do: let another one in, or delete the account. */
export const requireBrowser = (req: Request, _res: Response, next: NextFunction) => {
  if (req.cliSessionId) throw forbidden('browser_only', 'Do this in the web app.')
  next()
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw unauthorized()
    if (!roles.includes(req.user.role)) throw forbidden('forbidden', 'Insufficient permissions.')
    next()
  }
