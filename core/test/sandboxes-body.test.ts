import express from 'express'
import { describe, expect, test, vi } from 'vitest'

/*
 * A sandbox env body can be over 5 MB once multibyte/escaped values are JSON
 * encoded; POST /sandboxes must accept it up to its schema limits.
 */

const state = vi.hoisted(() => ({ env: null as Record<string, string> | null }))
vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    req.user = { id: 'u1' }
    next()
  },
}))
vi.mock('../src/services/sandbox-service.js', () => ({
  createSandbox: async (_userId: string, body: { env?: Record<string, string> }) => {
    state.env = body.env ?? {}
    return { id: 's1' }
  },
  toSandboxDto: (sandbox: { id: string }) => sandbox,
  toListedSandboxDto: (sandbox: { id: string }) => sandbox,
  listSandboxes: vi.fn(),
  syncSandboxes: vi.fn(),
  destroySandbox: vi.fn(),
  getSandbox: vi.fn(),
  getSandboxPreviewUrl: vi.fn(),
  refreshSandbox: vi.fn(),
}))

const { sandboxesRouter } = await import('../src/routes/sandboxes.ts')
const { bodyLimitFor } = await import('../src/middleware/body-limit.ts')
const { errorHandler } = await import('../src/middleware/error.ts')

describe('sandboxes route body limit', () => {
  test('accepts a max-size valid env body over 5 MB', async () => {
    const app = express()
    app.use(express.json({ limit: bodyLimitFor({ method: 'POST', path: '/sandboxes' })! }))
    app.use('/sandboxes', sandboxesRouter)
    app.use(errorHandler)
    const server = app.listen(0)
    try {
      const value = `${'\n'.repeat(16_384)}${'😀'.repeat(8_192)}` // 32,768 code units, ~64 KB JSON
      const env = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`VAR_${i}`, value]))
      const json = JSON.stringify({ credentialId: 'k1', env })
      expect(Buffer.byteLength(json)).toBeGreaterThan(5 * 1024 * 1024)
      const port = (server.address() as { port: number }).port
      const response = await fetch(`http://127.0.0.1:${port}/sandboxes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: json,
      })
      expect(response.status).toBe(201)
      expect(Object.keys(state.env!)).toHaveLength(100)
    } finally {
      server.close()
    }
  })
})
