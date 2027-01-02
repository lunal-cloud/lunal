import { validateHeaderName, validateHeaderValue } from 'node:http'
import type { HttpResponseHead } from '@lunal/shared'
import { z } from 'zod'

/*
 * The head of a response from a server in a sandbox, made fit to send on.
 * Node throws on a status, reason or header it can't write, and whatever runs
 * in the sandbox picks all three.
 */

const shape = z.object({
  // Any status a final answer can have: 1xx aren't one, and Node writes three digits.
  status: z.number().int().min(200).max(999),
  statusText: z.string().catch(''),
  headers: z.array(z.unknown()),
})
const pair = z.tuple([z.string(), z.string()])

/** The head as the daemon gave it, without what isn't a header at all. Null when it's no response. */
export const readResponseHead = (value: unknown): HttpResponseHead | null => {
  const parsed = shape.safeParse(value)
  if (!parsed.success) return null
  const headers = parsed.data.headers.flatMap((item) => {
    const header = pair.safeParse(item)
    return header.success ? [header.data] : []
  })
  return { ...parsed.data, headers }
}

/** `value` as it can go out in a header or a reason: text past Latin-1 as the UTF-8 bytes it was. Null when it can't. */
export const wireText = (value: string, name = 'x'): string | null => {
  const text = /[^\0-\xff]/.test(value) ? Buffer.from(value, 'utf8').toString('latin1') : value
  try {
    validateHeaderName(name)
    validateHeaderValue(name, text)
    return text
  } catch {
    return null
  }
}
