import { z } from 'zod'
import { contentTypeFor } from '../lib/media-type.js'
import { parseRetryAfter, slackApiRequest, SlackError } from '../lib/slack-client.js'
import { redactSlackPrivateValues, type SlackFileCandidate, type SlackTaskInput } from '../lib/slack-task-input.js'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_BYTES, taskAttachments } from '../lib/task-attachments.js'
import { authorizeSlackImport, slackImportFailure, type SlackTaskAuthorization } from './slack-task-context.js'
import { withSlackTaskToken } from './slack-task-routing.js'

const fileResponse = z.object({
  file: z.object({
    id: z.string(),
    name: z.string(),
    mimetype: z.string().optional(),
    size: z.number().int().nonnegative(),
    mode: z.enum(['hosted', 'snippet']),
    is_external: z.literal(false).optional(),
    url_private_download: z.string().optional(),
    url_private: z.string().optional(),
    channels: z.array(z.string()).optional(),
    groups: z.array(z.string()).optional(),
    ims: z.array(z.string()).optional(),
    shares: z
      .object({
        public: z.record(z.string(), z.unknown()).optional(),
        private: z.record(z.string(), z.unknown()).optional(),
      })
      .optional(),
  }),
})

const fileUrl = (raw: string | undefined) => {
  try {
    const url = new URL(raw ?? '')
    if (url.origin === 'https://files.slack.com' && !url.username && !url.password && url.pathname.startsWith('/files-pri/')) return url
  } catch {
    // Invalid URL from Slack.
  }
  return null
}

const safeFileName = (name: string) =>
  redactSlackPrivateValues(name)
    // oxlint-disable-next-line eslint/no-control-regex -- Strip control characters from provider filenames.
    .replace(/[/\\\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '_')
    .trim()
    .replace(/^\.+/, '_')
    .slice(0, 200) || 'file'

export const downloadSlackFile = async (token: string, url: URL, limit: number, signal: AbortSignal) => {
  if (!fileUrl(url.href)) throw new SlackError('file_not_allowed', 400)
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    const retryAfter = parseRetryAfter(response.headers.get('retry-after'))
    throw new SlackError('download_failed', response.status, undefined, retryAfter)
  }
  if (!response.body) throw new SlackError('download_failed', 502)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new SlackError('file_too_large', 413)
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw new SlackError('file_too_large', 413)
      chunks.push(chunk.value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export const importSlackFiles = async (input: SlackTaskInput, authorization: SlackTaskAuthorization, selected: SlackFileCandidate[]) => {
  const attachments: z.input<typeof taskAttachments> = []
  const included: SlackFileCandidate[] = []
  const omissions: string[] = []
  let retryAt = 0
  let remaining = MAX_ATTACHMENTS_BYTES
  const signal = AbortSignal.timeout(20_000)
  for (const candidate of selected) {
    const label = safeFileName(candidate.name)
    try {
      if (signal.aborted) throw new SlackError('import_timeout', 504)
      const allowed = await authorizeSlackImport(input, authorization.versions, 'files')
      if (!allowed.allowed) {
        omissions.push(allowed.message)
        break
      }
      const raw = await withSlackTaskToken(authorization, (token) =>
        slackApiRequest('files.info', token, { params: { file: candidate.id }, timeoutMs: 3500 }),
      )
      const result = fileResponse.safeParse(raw)
      if (!result.success) throw new SlackError('file_not_allowed', 400)
      const { file } = result.data
      const sharedHere =
        [file.channels, file.groups, file.ims].some((channels) => channels?.includes(input.channelId)) ||
        Object.hasOwn(file.shares?.public ?? {}, input.channelId) ||
        Object.hasOwn(file.shares?.private ?? {}, input.channelId)
      const url = fileUrl(file.url_private_download ?? file.url_private)
      if (file.id !== candidate.id || !sharedHere || !url) throw new SlackError('file_not_allowed', 400)
      const limit = Math.min(MAX_ATTACHMENT_BYTES, remaining)
      if (file.size > limit) throw new SlackError('file_too_large', 413)

      const current = await authorizeSlackImport(input, authorization.versions, 'files')
      if (!current.allowed) {
        omissions.push(current.message)
        break
      }
      const bytes = await downloadSlackFile(authorization.token, url, limit, AbortSignal.any([signal, AbortSignal.timeout(5000)]))
      if (bytes.byteLength !== file.size) throw new SlackError('file_changed', 409)
      remaining -= bytes.byteLength
      included.push(candidate)
      attachments.push({ name: safeFileName(file.name), mime: contentTypeFor(file.mimetype ?? ''), base64: bytes.toString('base64') })
    } catch (error) {
      if (error instanceof SlackError && error.isRevokedToken) throw error
      if (error instanceof SlackError && error.code === 'file_too_large') {
        omissions.push(`${label}: exceeds the 5 MB per-file limit or the 10 MB combined limit.`)
      } else if (error instanceof SlackError && error.code === 'file_not_allowed') {
        omissions.push(`${label}: this Slack-hosted file could not be verified in the conversation.`)
      } else {
        const failure = slackImportFailure(error, label)
        omissions.push(failure.message)
        if (failure.retryAt) {
          retryAt = failure.retryAt
          if (selected.at(-1) !== candidate) omissions.push('Remaining selected files were skipped after Slack limited requests.')
          break
        }
      }
    }
  }
  return { attachments: taskAttachments.parse(attachments), included, omissions, retryAt }
}
