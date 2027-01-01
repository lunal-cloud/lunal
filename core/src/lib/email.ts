import { env } from '../config/env.js'

/*
 * Emails Lunal sends itself, through Resend's API. Sign-in codes aren't among
 * them: Clerk sends those.
 */

/** Both email settings are present. */
export const emailEnabled = Boolean(env.RESEND_API_KEY && env.EMAIL_FROM)

export type Email = { subject: string; html: string; text: string }

/** For text people typed (a school's name, a reason) inside an email's HTML. */
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

/**
 * Sends one email, or does nothing when email isn't set up. `key` names what
 * it's about: Resend sends the same key once, however often it's asked.
 * Never throws: what the email tells them has already happened.
 */
export const sendEmail = async (to: string, email: Email, key: string) => {
  if (!emailEnabled) return
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], ...email }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) console.warn(`Couldn’t send email ${key}: ${response.status} ${(await response.text()).slice(0, 300)}`)
  } catch (error) {
    console.warn(`Couldn’t send email ${key}`, error)
  }
}
