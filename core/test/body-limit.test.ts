import express from 'express'
import { describe, expect, test } from 'vitest'
import { bodyLimitFor, CONFIG_LIMIT, FILE_LIMIT, PROMPT_LIMIT } from '../src/middleware/body-limit.ts'
import { errorHandler } from '../src/middleware/error.ts'

const req = (method: string, path: string) => ({ method, path })

describe('API body limits', () => {
  test('file saves and prompts keep their larger limits', () => {
    expect(bodyLimitFor(req('PUT', '/tasks/t1/files/content'))).toBe(FILE_LIMIT)
    expect(bodyLimitFor(req('POST', '/tasks'))).toBe(PROMPT_LIMIT)
    expect(bodyLimitFor(req('POST', '/tasks/t1/messages'))).toBe(PROMPT_LIMIT)
  })

  test('environments and sandboxes accept bodies up to their schema sizes', () => {
    expect(bodyLimitFor(req('POST', '/environments'))).toBe(CONFIG_LIMIT)
    expect(bodyLimitFor(req('PATCH', '/environments/e1'))).toBe(CONFIG_LIMIT)
    expect(bodyLimitFor(req('POST', '/sandboxes'))).toBe(CONFIG_LIMIT)
  })

  test('other routes keep the default 100 KB', () => {
    expect(bodyLimitFor(req('POST', '/settings'))).toBeNull()
    expect(bodyLimitFor(req('PATCH', '/tasks/t1'))).toBeNull()
    expect(bodyLimitFor(req('GET', '/tasks'))).toBeNull()
  })

  test('express.json over the limit reaches errorHandler as 413', async () => {
    const app = express()
    app.use(express.json({ limit: '1kb' }))
    app.post('/x', (_request, response) => void response.json({ ok: true }))
    app.use(errorHandler)
    const server = app.listen(0)
    try {
      const port = (server.address() as { port: number }).port
      const response = await fetch(`http://127.0.0.1:${port}/x`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'x'.repeat(2_000) }),
      })
      expect(response.status).toBe(413)
      expect(await response.json()).toEqual({ error: { code: 'payload_too_large', message: 'Request body is too large.' } })
    } finally {
      server.close()
    }
  })
})
