import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, test } from 'vitest'
import { API_LIMITS, limitByAccount, limitByAddress } from '../src/middleware/rate-limit.ts'

let server: Server | undefined
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())))

/** An API behind the limits, where the `x-user` header stands in for a Clerk session. */
const serve = async (limits = API_LIMITS) => {
  const app = express()
  app.use(
    limitByAddress(limits),
    limitByAccount(limits, (req) => req.get('x-user') ?? null),
  )
  app.use((_req, res) => void res.json({}))
  await new Promise<void>((ready) => (server = app.listen(0, '127.0.0.1', ready)))
  const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`
  return async (method: string, user?: string) => (await fetch(url, { method, headers: user ? { 'x-user': user } : {} })).status
}

const small = { address: 100, reads: 3, writes: 2, signedOut: 1 }

describe('API rate limits', () => {
  test('using up reads leaves changes (Stop, Send, Save) working', async () => {
    const call = await serve(small)
    for (let i = 0; i < 3; i++) expect(await call('GET', 'ana')).toBe(200)
    expect(await call('GET', 'ana')).toBe(429)
    expect(await call('POST', 'ana')).toBe(200)
  })

  test('changes have a limit of their own', async () => {
    const call = await serve(small)
    expect(await call('POST', 'ana')).toBe(200)
    expect(await call('DELETE', 'ana')).toBe(200)
    expect(await call('PUT', 'ana')).toBe(429)
    expect(await call('GET', 'ana')).toBe(200)
  })

  test('two accounts at one address do not use up each other’s', async () => {
    const call = await serve(small)
    for (let i = 0; i < 4; i++) await call('GET', 'ana')
    expect(await call('GET', 'ana')).toBe(429)
    expect(await call('GET', 'ben')).toBe(200)
  })

  test('signed out is limited by address, on its own', async () => {
    const call = await serve(small)
    expect(await call('GET')).toBe(200)
    expect(await call('POST')).toBe(429)
    expect(await call('GET', 'ana')).toBe(200)
  })

  test('one address has a limit over everything', async () => {
    const call = await serve({ ...small, address: 2 })
    expect(await call('GET', 'ana')).toBe(200)
    expect(await call('GET', 'ben')).toBe(200)
    expect(await call('GET', 'cleo')).toBe(429)
  })

  test('the real limits hold three tabs polling a task that takes the whole window to get ready', () => {
    // useTask every second and the thread list every four (web/src/hooks/useTasks.ts).
    const perTab = (60 / 1 + 60 / 4) * 15
    expect(API_LIMITS.reads).toBeGreaterThan(perTab * 3)
    expect(API_LIMITS.address).toBeGreaterThan(API_LIMITS.reads)
  })
})
