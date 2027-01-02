import { createHash } from 'node:crypto'
import { AwsClient } from 'aws4fetch'
import { env } from '../config/env.js'

/*
 * Cloudflare R2, through its S3 API: files users upload. The bucket stays
 * private; core reads objects back and serves them to their owner.
 */

const client =
  env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET
    ? new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: 's3', region: 'auto' })
    : null

/** All four R2 settings are present. */
export const r2Enabled = client !== null

const url = (key: string) =>
  `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`

const send = async (key: string, init: RequestInit) => {
  if (!client) throw new Error('R2 is not configured')
  return client.fetch(url(key), init)
}

export const putObject = async (key: string, body: Uint8Array, contentType: string) => {
  const response = await send(key, { method: 'PUT', body: body as BodyInit, headers: { 'Content-Type': contentType } })
  if (!response.ok) throw new Error(`R2 upload failed (${response.status})`)
}

/** The object, or null when there's none. */
export const getObject = async (key: string) => {
  const response = await send(key, { method: 'GET' })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`R2 read failed (${response.status})`)
  return response
}

/** A link anyone can GET the object from for `seconds`, without our keys. */
export const presignGet = async (key: string, seconds: number) => {
  if (!client) throw new Error('R2 is not configured')
  const signed = new URL(url(key))
  signed.searchParams.set('X-Amz-Expires', String(seconds))
  const request = await client.sign(signed.toString(), { method: 'GET', aws: { signQuery: true } })
  return request.url
}

/** A link anyone can PUT the object to for `seconds`, without our keys. */
export const presignPut = async (key: string, seconds: number) => {
  if (!client) throw new Error('R2 is not configured')
  const signed = new URL(url(key))
  signed.searchParams.set('X-Amz-Expires', String(seconds))
  const request = await client.sign(signed.toString(), { method: 'PUT', aws: { signQuery: true } })
  return request.url
}

/** Every key under `prefix`. */
export const listKeys = async (prefix: string) => {
  if (!client) throw new Error('R2 is not configured')
  const keys: string[] = []
  const seen = new Set<string>()
  let token: string | undefined
  do {
    const list = new URL(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}`)
    list.searchParams.set('list-type', '2')
    list.searchParams.set('prefix', prefix)
    if (token) list.searchParams.set('continuation-token', token)
    const response = await client.fetch(list.toString())
    if (!response.ok) throw new Error(`R2 list failed (${response.status})`)
    const xml = await response.text()
    const truncated = /<IsTruncated>(true|false)<\/IsTruncated>/.exec(xml)?.[1]
    if (!truncated || !/<\/ListBucketResult>\s*$/.test(xml)) throw new Error('Incomplete R2 listing')
    const count = /<KeyCount>(\d+)<\/KeyCount>/.exec(xml)?.[1]
    const start = keys.length
    for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
      const key = unescapeXml(match[1]!)
      if (!key.startsWith(prefix)) throw new Error('R2 returned a key outside the requested prefix')
      keys.push(key)
    }
    if (count !== undefined && keys.length - start !== Number(count)) throw new Error('Incomplete R2 listing')
    if (truncated === 'false') break
    token = unescapeXml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '')
    if (!token || seen.has(token)) throw new Error('Invalid R2 continuation token')
    seen.add(token)
  } while (token)
  return keys
}

// XML normalizes literal line endings. Character references preserve exact keys.
const escapeXml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')

const entities: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
const unescapeXml = (text: string) =>
  text.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[\da-fA-F]+);/g, (_, ref: string) => {
    if (ref.startsWith('#x')) return String.fromCodePoint(parseInt(ref.slice(2), 16))
    if (ref.startsWith('#')) return String.fromCodePoint(Number(ref.slice(1)))
    return entities[ref]!
  })

const DELETE_BATCH_SIZE = 1000

/** Builds an S3/R2 DeleteObjects XML payload and its required Content-MD5 header. */
const buildDeleteObjectsPayload = (keys: readonly string[]) => {
  // Lunal generates the snapshot keys. An XML-forbidden control character in
  // an arbitrary object name would cause R2 to reject the entire batch.
  const body = `<?xml version="1.0" encoding="UTF-8"?><Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${keys
    .map((key) => `<Object><Key>${escapeXml(key)}</Key></Object>`)
    .join('')}<Quiet>true</Quiet></Delete>`
  const contentMd5 = createHash('md5').update(body, 'utf8').digest('base64')
  return { body, contentMd5 }
}

const withoutNamespaces = (xml: string) => xml.replace(/<([/]?)[\w.-]+:/g, '<$1')
const errorCode = (xml: string) => /<Code>([\w.-]+)<\/Code>/.exec(xml)?.[1]

/** A successful HTTP response can still contain an Error for each key R2 couldn't delete. */
const deleteErrors = (xml: string) => {
  if (!/<DeleteResult\b[^>]*\/>\s*$|<\/DeleteResult>\s*$/.test(xml)) throw new Error('Incomplete R2 delete result')
  return xml
    .split(/<Error\b/)
    .slice(1)
    .map((fragment) => {
      // An Error without a Key can be followed by a successful Deleted entry.
      const error = /^[^>]*>([\s\S]*?)<\/Error>/.exec(fragment)?.[1] ?? ''
      const key = /<Key>([^<]*)<\/Key>/.exec(error)?.[1]
      const code = errorCode(error) ?? 'unknown'
      return `${key ? JSON.stringify(unescapeXml(key)) : 'unknown key'} (${code})`
    })
}

/** Try every batch, then report any failed keys or requests to the cleanup caller. */
export const deleteObjects = async (keys: readonly string[]) => {
  if (!client || !keys.length) return
  const endpoint = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}?delete`
  const failures: string[] = []
  for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
    const batch = keys.slice(i, i + DELETE_BATCH_SIZE)
    const { body, contentMd5 } = buildDeleteObjectsPayload(batch)
    try {
      const response = await client.fetch(endpoint, {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/xml', 'Content-MD5': contentMd5 },
      })
      if (!response.ok) {
        const xml = withoutNamespaces(await response.text().catch(() => ''))
        const code = errorCode(xml)
        const message = /<Message>([^<]*)<\/Message>/.exec(xml)?.[1]
        const detail = message && JSON.stringify(unescapeXml(message).slice(0, 500))
        throw new Error([`HTTP ${response.status}`, code, detail].filter(Boolean).join(' '))
      }
      failures.push(...deleteErrors(withoutNamespaces(await response.text())))
    } catch (error) {
      failures.push(`batch starting at ${JSON.stringify(batch[0])} (${error instanceof Error ? error.message : 'request failed'})`)
    }
  }
  if (failures.length) {
    const summary = failures.slice(0, 5).join(', ')
    throw new AggregateError(failures, `R2 delete failed for ${summary}${failures.length > 5 ? '…' : ''}`)
  }
}

/** Deletes every object under `prefix` in batches of up to 1,000. Nothing to do when R2 isn't configured. */
export const deletePrefix = async (prefix: string) => {
  if (!client) return
  if (!prefix) throw new Error('Cannot delete R2 objects with an empty prefix')
  // Finish pagination and validate every key before changing the listing.
  await deleteObjects(await listKeys(prefix))
}

export const deleteObject = async (key: string) => {
  const response = await send(key, { method: 'DELETE' })
  if (!response.ok && response.status !== 404) throw new Error(`R2 delete failed (${response.status})`)
}
