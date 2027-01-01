import express from 'express'
import { describe, expect, test, vi } from 'vitest'

/*
 * A schema-valid environment body is several MB once JSON-escaped; the route
 * must accept it rather than answering 413.
 */

const state = vi.hoisted(() => ({ body: null as Record<string, unknown> | null }))
vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    req.user = { id: 'u1' }
    next()
  },
}))
// Made in the background, on a sandbox: not here.
vi.mock('../src/services/environment-snapshots.js', () => ({ saveNewEnvironment: async () => {} }))
vi.mock('../src/services/environment-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/environment-service.ts')>()
  return {
    ...actual,
    createEnvironment: async (_userId: string, body: Record<string, unknown>) => {
      state.body = body
      return { id: 'e1' }
    },
    updateEnvironment: async (_userId: string, id: string, body: Record<string, unknown>) => {
      state.body = body
      return { id }
    },
    toEnvironmentDto: (environment: { id: string }) => environment,
  }
})

const { environmentsRouter } = await import('../src/routes/environments.ts')
const { errorHandler } = await import('../src/middleware/error.ts')

const appWithEnvironments = () => {
  const app = express()
  app.use('/environments', environmentsRouter)
  app.use(errorHandler)
  return app
}

describe('environments route body limit', () => {
  test('accepts a schema-valid body larger than 5 MB (about 19 MB here) with escaped and multibyte values', async () => {
    const server = appWithEnvironments().listen(0)
    try {
      const value = `${'\n'.repeat(16_000)}${'😀'.repeat(8_000)}` // 32,000 code units, ~64 KB JSON
      const envVars = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`VAR_${i}`, value]))
      const repoEnvVars = Object.fromEntries(
        Array.from({ length: 10 }, (_, r) => [
          `owner/repo${r}`,
          Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`R_${i}`, value])),
        ]),
      )
      const body = {
        repos: [{ fullName: 'owner/repo', baseBranch: null }],
        setupScript: 'echo hi',
        newBranchPerTask: true,
        envVars,
        repoEnvVars,
      }
      const json = JSON.stringify(body)
      expect(Buffer.byteLength(json)).toBeGreaterThan(5 * 1024 * 1024)
      const port = (server.address() as { port: number }).port
      const response = await fetch(`http://127.0.0.1:${port}/environments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: json,
      })
      expect(response.status).toBe(201)
      expect(Object.keys(state.body!.envVars as object)).toHaveLength(100)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('accepts 100 repo script sets and 100 repo env var sets', async () => {
    const server = appWithEnvironments().listen(0)
    try {
      const repoScripts = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`owner/repo#d${i}`, { setup: 'echo hi' }]))
      const repoEnvVars = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`owner/repo#d${i}/.env`, {}]))
      const port = (server.address() as { port: number }).port
      const response = await fetch(`http://127.0.0.1:${port}/environments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repos: [{ fullName: 'owner/repo', baseBranch: null }],
          newBranchPerTask: false,
          repoScripts,
          repoEnvVars,
        }),
      })
      expect(response.status).toBe(201)
      expect(Object.keys(state.body!.repoScripts as object)).toHaveLength(100)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('PATCH /environments/:id is parsed with the larger limit after auth (over 100 KB)', async () => {
    const server = appWithEnvironments().listen(0)
    try {
      const port = (server.address() as { port: number }).port
      const setupScript = '\u0001'.repeat(50_000) // 50k chars, ~300 KB JSON (over the 100 KB default)
      const response = await fetch(`http://127.0.0.1:${port}/environments/e1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupScript }),
      })
      expect(response.status).toBe(200)
      expect(state.body!.setupScript).toBe(setupScript)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
