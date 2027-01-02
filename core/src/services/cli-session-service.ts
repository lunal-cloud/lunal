import { createHash, randomBytes, randomInt } from 'node:crypto'
import { env } from '../config/env.js'
import { HttpError, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'

/*
 * Signing in to Lunal from a terminal (`lunal`, the cli package).
 *
 * The terminal asks for a login and gets a secret, kept to itself, and a short
 * code, which it shows. The web app, where they're signed in, shows the same
 * code and the computer's name, and lets it in. The terminal then trades its
 * secret for a token of its own, once. Only hashes of the two are kept.
 */

const PREFIX = 'lunal_cli_'
const LOGIN_TTL_MS = 10 * 60_000
/** A terminal not used for this long is signed out. */
const UNUSED_MS = 90 * 24 * 60 * 60_000
/** When it was last used is written down about this often. */
const TOUCH_MS = 60 * 60_000
/** No vowels (so no words) and nothing that looks like something else. */
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')

export const isCliToken = (token: string) => token.startsWith(PREFIX)

/** The terminal's token in an Authorization header, or null when it holds something else. */
export const cliTokenOf = (authorization: string | undefined) => {
  const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1]
  return token && isCliToken(token) ? token : null
}

/** "bcdf ghjk" as it's kept: "BCDF-GHJK". */
const tidyCode = (code: string) =>
  code
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .replace(/^(.{4})(.+)$/, '$1-$2')

export const startCliLogin = async (name: string) => {
  await prisma.cliLogin.deleteMany({ where: { expiresAt: { lt: new Date() } } })
  const secret = randomBytes(32).toString('base64url')
  const code = tidyCode(Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(''))
  const expiresAt = new Date(Date.now() + LOGIN_TTL_MS)
  await prisma.cliLogin.create({ data: { deviceHash: hash(secret), userCode: code, name, expiresAt } })
  const web = env.WEB_ORIGINS[0]!
  return { secret, code, url: `${web}/cli?code=${code}`, web, expiresAt }
}

const waitingLogin = async (code: string) => {
  const login = await prisma.cliLogin.findFirst({ where: { userCode: tidyCode(code), userId: null, expiresAt: { gt: new Date() } } })
  if (!login) throw notFoundError('That code ran out or was used. Run `lunal` again for a new one.')
  return login
}

/** What the web app shows before they let it in. */
export const getCliLogin = async (code: string) => {
  const { userCode, name, createdAt } = await waitingLogin(code)
  return { code: userCode, name, createdAt }
}

/** Lets the terminal in as this user, or turns it away. */
export const answerCliLogin = async (userId: string, code: string, allow: boolean) => {
  const { id } = await waitingLogin(code)
  const { count } = allow
    ? await prisma.cliLogin.updateMany({ where: { id, userId: null }, data: { userId } })
    : await prisma.cliLogin.deleteMany({ where: { id, userId: null } })
  if (!count) throw notFoundError('That code ran out or was used. Run `lunal` again for a new one.')
}

/** The terminal's token once it's been let in (it works once), or null while nobody has answered. */
export const claimCliLogin = async (secret: string) => {
  const deviceHash = hash(secret)
  const login = await prisma.cliLogin.findUnique({ where: { deviceHash } })
  if (!login || login.expiresAt < new Date()) throw new HttpError(410, 'login_ended', 'That sign-in was turned down or ran out of time.')
  if (!login.userId) return null
  const token = `${PREFIX}${randomBytes(32).toString('base64url')}`
  const { userId, name } = login
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.cliLogin.deleteMany({ where: { id: login.id } })
    if (!count) throw new HttpError(410, 'login_ended', 'That sign-in was used already.')
    await tx.cliSession.create({ data: { userId, name, tokenHash: hash(token) } })
  })
  return token
}

/** The session a terminal's token is for, with its user. Null when it was signed out or went unused too long. */
export const cliSession = async (token: string) => {
  const session = await prisma.cliSession.findUnique({ where: { tokenHash: hash(token) }, include: { user: true } })
  if (!session) return null
  const unused = Date.now() - session.lastUsedAt.getTime()
  if (unused > UNUSED_MS) {
    await prisma.cliSession.deleteMany({ where: { id: session.id } })
    return null
  }
  if (unused > TOUCH_MS) {
    void prisma.cliSession.updateMany({ where: { id: session.id }, data: { lastUsedAt: new Date() } }).catch(() => {})
  }
  return session
}

export const listCliSessions = (userId: string) =>
  prisma.cliSession.findMany({
    where: { userId, lastUsedAt: { gt: new Date(Date.now() - UNUSED_MS) } },
    select: { id: true, name: true, lastUsedAt: true, createdAt: true },
    orderBy: { lastUsedAt: 'desc' },
  })

/** Signs out one of their terminals, or all of them. */
export const endCliSessions = async (userId: string, id?: string) => {
  await prisma.cliSession.deleteMany({ where: { userId, id } })
}
