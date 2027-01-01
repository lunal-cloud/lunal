import { env } from '../config/env.js'
import { escapeHtml, type Email } from '../lib/email.js'

/** What students are told by email about their free year (student-service.ts). */

const web = env.WEB_ORIGINS[0]!.replace(/\/+$/, '')

/** The same words as HTML and as plain text, with one button. */
const compose = (subject: string, paragraphs: string[], button: { label: string; url: string }): Email => ({
  subject,
  text: [...paragraphs, `${button.label}: ${button.url}`, 'Lunal'].join('\n\n'),
  html: `<!doctype html>
<html lang="en">
<body style="margin:0;padding:32px 16px;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<div style="max-width:480px;margin:0 auto;padding:32px;background:#ffffff;border-radius:12px;color:#171717;font-size:15px;line-height:24px">
<h1 style="margin:0 0 16px;font-size:20px;line-height:28px;font-weight:600">${escapeHtml(subject)}</h1>
${paragraphs.map((text) => `<p style="margin:0 0 16px">${escapeHtml(text)}</p>`).join('\n')}
<p style="margin:24px 0 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:10px 18px;background:#171717;border-radius:8px;color:#ffffff;font-weight:500;text-decoration:none">${escapeHtml(button.label)}</a></p>
</div>
<p style="margin:16px 0 0;text-align:center;color:#737373;font-size:13px">Lunal</p>
</body>
</html>`,
})

export const approvedEmail = (school: string, until: Date) =>
  compose(
    'Your free year of Lunal is on',
    [
      `You’re verified as a student at ${school}.`,
      `You have the Self-host plan free until ${until.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })}. You can renew it in the last 30 days, while you’re still studying.`,
    ],
    { label: 'Open Lunal', url: `${web}/tasks/new` },
  )

export const rejectedEmail = (school: string, reason: string | null) =>
  compose(
    'We couldn’t verify your student document',
    [
      `We checked the document you sent for ${school}, and couldn’t approve it.`,
      ...(reason ? [`Reason: ${reason}`] : []),
      'You can send another one: a current student ID or enrollment letter, with your name, your school and a date on it.',
    ],
    { label: 'Try again', url: `${web}/students` },
  )
