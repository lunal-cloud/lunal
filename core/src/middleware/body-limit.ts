import type { Request } from 'express'

/** Most JSON bodies stay small. */
export const JSON_LIMIT = '100kb'
/** Saving an edited file (up to 1 MB of text). */
export const FILE_LIMIT = '2mb'
/** A prompt can carry files (10 MB, as base64). */
export const PROMPT_LIMIT = '15mb'
/**
 * Environment and sandbox configs can carry up to their schema limits, with
 * JSON escaping: 3 global + 100×3 repo scripts of 50k chars, plus 100 + 200
 * env vars of 32k chars (worst case 6 bytes per code unit) ≈ 148.6 MB.
 */
export const CONFIG_LIMIT = '150mb'

/** The body limit for a request under `/api`, or null for the default. */
export const bodyLimitFor = (req: Pick<Request, 'method' | 'path'>): string | null => {
  if (req.method === 'PUT' && /^\/tasks\/[^/]+\/files\/content$/i.test(req.path)) return FILE_LIMIT
  if (req.method === 'POST' && /^\/tasks(\/[^/]+\/messages)?\/?$/i.test(req.path)) return PROMPT_LIMIT
  if (/^\/(environments|sandboxes)(\/|$)/i.test(req.path)) return CONFIG_LIMIT
  return null
}
