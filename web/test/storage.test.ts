import { afterEach, describe, expect, test, vi } from 'vitest'
import { storage } from '../src/lib/storage'

describe('storage', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('reads and writes through localStorage', () => {
    const items = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    })
    expect(storage.get('a')).toBeNull()
    storage.set('a', 'b')
    expect(storage.get('a')).toBe('b')
  })

  test('a blocked localStorage neither throws nor remembers', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    })
    expect(storage.get('a')).toBeNull()
    expect(() => storage.set('a', 'b')).not.toThrow()
  })
})
