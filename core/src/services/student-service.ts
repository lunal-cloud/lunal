import { randomUUID } from 'node:crypto'
import type { Prisma, StudentVerification, User } from '../generated/prisma/client.js'
import { clerk } from '../lib/clerk.js'
import { sendEmail } from '../lib/email.js'
import { badRequest, conflict, HttpError, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { deleteObject, getObject, putObject, r2Enabled } from '../lib/r2.js'
import { schoolOf } from '../lib/school-domains.js'
import { billingEnabled, isStudent } from './billing-service.js'
import { approvedEmail, rejectedEmail } from './student-emails.js'

/*
 * Students get the Self-host plan free for a year (User.studentUntil).
 *
 *   school email   Clerk sends the code and verifies the address; we check it
 *                  belongs to a school and approve at once. First year only:
 *                  many schools let people keep their address after leaving.
 *   document       A student ID or enrollment letter, kept in R2 and checked
 *                  by hand in the admin dashboard. For anyone without a school
 *                  address, and for every year after the first.
 *
 * Every request stays in StudentVerification. They're emailed when they're
 * approved, and when a document is turned down (student-emails.ts).
 */

/** They can renew this long before their year ends. */
const RENEW_BEFORE_DAYS = 30
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

/** A year after `from`, or after the current year's end when renewed early. */
export const yearFrom = (from: Date, current: Date | null) => {
  const end = new Date(current && current > from ? current : from)
  end.setUTCFullYear(end.getUTCFullYear() + 1)
  return end
}

/** One spelling per mailbox: lowercase, without a "+tag". */
export const normalizeEmail = (email: string) => {
  const [name = '', domain = ''] = email.trim().toLowerCase().split('@')
  return `${name.split('+')[0]}@${domain}`
}

/** The file's own first bytes, not its name or the header, decide its type. */
export const documentType = (bytes: Uint8Array): { type: string; ext: string } | null => {
  const at = (offset: number, text: string) => Buffer.from(bytes.subarray(offset, offset + text.length)).toString('latin1') === text
  if (at(0, '\x89PNG')) return { type: 'image/png', ext: 'png' }
  if (at(0, '\xff\xd8\xff')) return { type: 'image/jpeg', ext: 'jpg' }
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { type: 'image/webp', ext: 'webp' }
  if (at(0, '%PDF-')) return { type: 'application/pdf', ext: 'pdf' }
  return null
}

type Student = Pick<User, 'id' | 'selfHostLicensedAt' | 'studentUntil'>

/** Whether they can ask now: not while a bought plan or most of a free year is left. */
const canApply = (user: Student) =>
  billingEnabled &&
  user.selfHostLicensedAt === null &&
  !(user.studentUntil && user.studentUntil.getTime() > Date.now() + RENEW_BEFORE_DAYS * 24 * 60 * 60_000)

const requireCanApply = (user: Student) => {
  if (!billingEnabled) throw new HttpError(404, 'billing_disabled', 'Payments are not set up on this server.')
  if (user.selfHostLicensedAt) throw conflict('already_licensed', 'You already have the Self-host plan.')
  if (!canApply(user)) throw conflict('already_student', `You can renew in the last ${RENEW_BEFORE_DAYS} days of your free year.`)
}

/** The first year can come from a school email; after that, a document. */
const usedFreeYear = async (db: Prisma.TransactionClient, userId: string) =>
  (await db.studentVerification.count({ where: { userId, status: { in: ['APPROVED', 'REVOKED'] } } })) > 0

const findPending = (db: Prisma.TransactionClient, userId: string) =>
  db.studentVerification.findFirst({ where: { userId, status: 'PENDING' }, select: { id: true } })

/** Requests about the same user or address wait for each other, until the transaction ends. */
const lock = (tx: Prisma.TransactionClient, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`student:${key}`}))`

const requireSchool = (email: string) => {
  const school = schoolOf(email)
  if (!school) throw badRequest('not_a_school', 'We don’t know this school’s email. Upload your student ID instead.')
  return school
}

export const studentStatus = async (user: Student) => {
  const [latest, used] = await Promise.all([
    prisma.studentVerification.findFirst({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } }),
    usedFreeYear(prisma, user.id),
  ])
  return {
    /** Their free year's end, while it runs. */
    until: isStudent(user) ? user.studentUntil : null,
    canApply: canApply(user),
    /** A school email is enough (the first year); else a document. */
    emailAllowed: !used,
    /** Documents can be uploaded (R2 is set up). */
    uploadsEnabled: r2Enabled,
    latest: latest && {
      method: latest.method,
      status: latest.status,
      school: latest.school,
      reason: latest.reason,
      createdAt: latest.createdAt,
    },
  }
}

/** The school an address belongs to, checked before Clerk sends it a code. */
export const checkSchoolEmail = async (user: Student, email: string) => {
  requireCanApply(user)
  const school = requireSchool(email)
  if (await usedFreeYear(prisma, user.id)) throw conflict('document_needed', 'To renew, upload a current student ID or enrollment letter.')
  await requireUnusedEmail(prisma, user.id, normalizeEmail(email))
  return { school: school.name }
}

const requireUnusedEmail = async (db: Prisma.TransactionClient, userId: string, schoolEmail: string) => {
  const other = await db.studentVerification.findFirst({ where: { schoolEmail, userId: { not: userId } }, select: { id: true } })
  if (other) throw conflict('email_used', 'This school email already gave another account a free year.')
}

/** Starts the free year from a school email that Clerk has verified on their account. */
export const verifySchoolEmail = async (user: Student & Pick<User, 'clerkId' | 'email'>, email: string) => {
  requireCanApply(user)
  const school = requireSchool(email)
  // Clerk is asked, not the browser: only an address it has verified counts.
  const wanted = email.trim().toLowerCase()
  const account = await clerk.users.getUser(user.clerkId)
  const address = account.emailAddresses.find((entry) => entry.emailAddress.toLowerCase() === wanted)
  if (address?.verification?.status !== 'verified')
    throw badRequest('email_unverified', 'Enter the code we sent to your school email first.')

  const schoolEmail = normalizeEmail(email)
  const approved = await prisma.$transaction(async (tx) => {
    // Always in this order, so two requests can't wait on each other.
    await lock(tx, user.id)
    await lock(tx, schoolEmail)
    if (await usedFreeYear(tx, user.id)) throw conflict('document_needed', 'To renew, upload a current student ID or enrollment letter.')
    await requireUnusedEmail(tx, user.id, schoolEmail)
    const now = new Date()
    const expiresAt = yearFrom(now, null)
    // A document still waiting has nothing left to decide.
    await tx.studentVerification.updateMany({
      where: { userId: user.id, status: 'PENDING' },
      data: { status: 'REJECTED', reason: 'Verified by school email instead.', reviewedAt: now },
    })
    const row = await tx.studentVerification.create({
      data: { userId: user.id, method: 'EMAIL', status: 'APPROVED', school: school.name, schoolEmail, reviewedAt: now, expiresAt },
    })
    await tx.user.update({ where: { id: user.id }, data: { studentUntil: expiresAt } })
    return { id: row.id, expiresAt }
  })
  // Not waited for: they're approved either way.
  void sendEmail(user.email, approvedEmail(school.name, approved.expiresAt), `student-${approved.id}-approved`)
}

/** Puts a document in R2 and in the admin dashboard's queue. */
export const submitDocument = async (user: Student, school: string, bytes: Uint8Array) => {
  requireCanApply(user)
  if (!r2Enabled) throw new HttpError(503, 'uploads_unavailable', 'Uploads are not set up on this server.')
  const kind = documentType(bytes)
  if (!kind) throw badRequest('invalid_document', 'Use a PNG, JPEG, WebP or PDF file.')
  const waiting = () => conflict('already_pending', 'We’re already checking a document you sent.')
  if (await findPending(prisma, user.id)) throw waiting()

  const documentKey = `students/${user.id}/${randomUUID()}.${kind.ext}`
  await putObject(documentKey, bytes, kind.type)
  try {
    await prisma.$transaction(async (tx) => {
      await lock(tx, user.id)
      if (await findPending(tx, user.id)) throw waiting()
      await tx.studentVerification.create({
        data: { userId: user.id, method: 'DOCUMENT', school, documentKey, documentType: kind.type },
      })
    })
  } catch (error) {
    await deleteObject(documentKey).catch(() => {})
    throw error
  }
}

// --- The admin dashboard ---

/** Approves or turns down a waiting document, or takes an approved year back. */
export const reviewStudent = async (id: string, decision: { status: 'APPROVED' | 'REJECTED' | 'REVOKED'; reason: string | null }) => {
  const found = await prisma.studentVerification.findUnique({ where: { id }, select: { userId: true, user: { select: { email: true } } } })
  if (!found) throw notFoundError('Not found')
  const reviewed = await prisma.$transaction(async (tx) => {
    await lock(tx, found.userId)
    const row: StudentVerification = await tx.studentVerification.findUniqueOrThrow({ where: { id } })
    const from = decision.status === 'REVOKED' ? 'APPROVED' : 'PENDING'
    if (row.status !== from) throw conflict('already_reviewed', 'This request was already reviewed.')
    const now = new Date()
    if (decision.status === 'APPROVED') {
      const user = await tx.user.findUniqueOrThrow({ where: { id: row.userId }, select: { studentUntil: true } })
      const expiresAt = yearFrom(now, user.studentUntil)
      await tx.user.update({ where: { id: row.userId }, data: { studentUntil: expiresAt } })
      return tx.studentVerification.update({ where: { id }, data: { status: 'APPROVED', reason: null, reviewedAt: now, expiresAt } })
    }
    if (decision.status === 'REVOKED') await tx.user.update({ where: { id: row.userId }, data: { studentUntil: null } })
    return tx.studentVerification.update({ where: { id }, data: { status: decision.status, reason: decision.reason, reviewedAt: now } })
  })
  // Not waited for: the decision stands either way.
  if (reviewed.status === 'APPROVED' && reviewed.expiresAt)
    void sendEmail(found.user.email, approvedEmail(reviewed.school, reviewed.expiresAt), `student-${id}-approved`)
  if (reviewed.status === 'REJECTED')
    void sendEmail(found.user.email, rejectedEmail(reviewed.school, reviewed.reason), `student-${id}-rejected`)
  return reviewed
}

/** A request's document, or null when it has none (or it's gone). */
export const studentDocument = async (id: string) => {
  const row = await prisma.studentVerification.findUnique({ where: { id }, select: { documentKey: true, documentType: true } })
  if (!row?.documentKey || !row.documentType || !r2Enabled) return null
  const object = await getObject(row.documentKey)
  return object && { type: row.documentType, bytes: Buffer.from(await object.arrayBuffer()) }
}
