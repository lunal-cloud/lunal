import type { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'
import { isProduction } from '../config/env.js'
import { errorReason } from '../lib/error-reason.js'
import { HttpError } from '../lib/http-error.js'

export const notFound = (_req: Request, res: Response) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Route not found.' } })
}

/**
 * Cloudflare, in front of this server, swaps the body of a 502 or 504 for its
 * own error page, so the app never saw our message ("Couldn't start the
 * desktop." and no reason). Those go out as 503, which it passes on untouched.
 */
const sentStatus = (status: number) => (status === 502 || status === 504 ? 503 : status)

// Never leaks stack traces, nor internal messages in production.
export const errorHandler = (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(sentStatus(err.status)).json({ error: { code: err.code, message: err.message } })
    return
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: { code: 'validation_error', message: 'Invalid request.', issues: err.issues },
    })
    return
  }

  // Malformed JSON bodies from express.json().
  if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Malformed JSON body.' } })
    return
  }

  // A body over the route's size limit.
  if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large.' } })
    return
  }

  // Other client body errors from express.json() (aborted, unsupported encoding/charset, corrupt gzip…).
  if (typeof err === 'object' && err !== null) {
    const { expose, status, statusCode, message } = err as { expose?: boolean; status?: number; statusCode?: number; message?: unknown }
    const code = status ?? statusCode
    if (expose && typeof code === 'number' && code >= 400 && code < 500) {
      res.status(code).json({
        error: { code: 'bad_request', message: typeof message === 'string' && message ? message : 'Invalid request.' },
      })
      return
    }
  }

  console.error(err)
  const message = isProduction ? 'Something went wrong.' : `Something went wrong: ${errorReason(err)}`
  res.status(500).json({ error: { code: 'internal_error', message } })
}
