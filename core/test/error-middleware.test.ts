import type { NextFunction, Request, Response } from 'express'
import { describe, expect, test } from 'vitest'
import { HttpError } from '../src/lib/http-error.ts'
import { errorHandler } from '../src/middleware/error.ts'

const sentFor = (error: unknown) => {
  const sent: { status?: number; body?: unknown } = {}
  const res = {
    status(code: number) {
      sent.status = code
      return this
    },
    json(body: unknown) {
      sent.body = body
    },
  }
  errorHandler(error, {} as Request, res as unknown as Response, (() => {}) as NextFunction)
  return sent
}

describe('errorHandler', () => {
  test.each([502, 504])('a %i goes out as 503, its message intact (Cloudflare replaces the body of a 502 or 504)', (status) => {
    expect(sentFor(new HttpError(status, 'desktop_failed', 'This sandbox runs Alpine.'))).toEqual({
      status: 503,
      body: { error: { code: 'desktop_failed', message: 'This sandbox runs Alpine.' } },
    })
  })

  test.each([400, 404, 409, 422, 503])('a %i keeps its status', (status) => {
    expect(sentFor(new HttpError(status, 'code', 'Message.')).status).toBe(status)
  })

  test('a body over the size limit is 413 payload_too_large', () => {
    expect(sentFor(Object.assign(new Error('too large'), { type: 'entity.too.large' }))).toEqual({
      status: 413,
      body: { error: { code: 'payload_too_large', message: 'Request body is too large.' } },
    })
  })

  test.each([
    ['request.aborted', 400, 'request aborted'],
    ['encoding.unsupported', 415, 'unsupported encoding'],
    ['charset.unsupported', 415, 'unsupported charset'],
    ['request.size.invalid', 400, 'request size did not match content length'],
  ])('body-parser client error %s keeps its 4xx status', (type, status, message) => {
    expect(sentFor(Object.assign(new Error(message), { type, status, expose: true }))).toEqual({
      status,
      body: { error: { code: 'bad_request', message } },
    })
  })

  test('a corrupt gzip body reported by body-parser is a 400, not 500', () => {
    expect(sentFor(Object.assign(new Error('incorrect header check'), { status: 400, expose: true }))).toEqual({
      status: 400,
      body: { error: { code: 'bad_request', message: 'incorrect header check' } },
    })
  })
})
