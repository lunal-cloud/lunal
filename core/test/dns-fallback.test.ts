import dns from 'node:dns'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const originalLookup = dns.lookup
const originalPromiseLookup = dns.promises.lookup

beforeEach(() => vi.resetModules())
afterEach(() => {
  vi.restoreAllMocks()
  dns.lookup = originalLookup
  dns.promises.lookup = originalPromiseLookup
})

describe('DNS fallback', () => {
  test('preserves the address and family returned by promisified lookup', async () => {
    const expected = await promisify(originalLookup)('127.0.0.1')
    await import('../src/lib/dns-fallback.ts')
    expect(await promisify(dns.lookup)('127.0.0.1')).toEqual(expected)
  })

  test('preserves the array returned by promisified lookup with all: true', async () => {
    const expected = await promisify(originalLookup)('127.0.0.1', { all: true })
    await import('../src/lib/dns-fallback.ts')
    expect(await promisify(dns.lookup)('127.0.0.1', { all: true })).toEqual(expected)
  })

  test('keeps callback lookup working', async () => {
    await import('../src/lib/dns-fallback.ts')
    const result = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      dns.lookup('127.0.0.1', (error, address, family) => {
        if (error) return reject(error)
        resolve({ address, family })
      })
    })
    expect(result).toEqual({ address: '127.0.0.1', family: 4 })
  })

  test('preserves the promisified result when public DNS resolves a system lookup failure', async () => {
    const systemLookup = vi.fn((_hostname, _options, callback) => {
      callback(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))
    })
    // The stand-in must carry the same Node promisify metadata as the real function.
    for (const symbol of Object.getOwnPropertySymbols(originalLookup)) {
      Object.defineProperty(systemLookup, symbol, Object.getOwnPropertyDescriptor(originalLookup, symbol)!)
    }
    dns.lookup = systemLookup as typeof dns.lookup
    const resolve4 = vi.spyOn(dns.promises.Resolver.prototype, 'resolve4').mockResolvedValue(['192.0.2.1'])
    const resolve6 = vi.spyOn(dns.promises.Resolver.prototype, 'resolve6').mockResolvedValue([])
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await import('../src/lib/dns-fallback.ts')
    expect(await promisify(dns.lookup)('fallback.example', 4)).toEqual({ address: '192.0.2.1', family: 4 })
    expect(resolve4).toHaveBeenCalledWith('fallback.example')
    expect(resolve6).not.toHaveBeenCalled()
  })
})
