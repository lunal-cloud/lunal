import { describe, expect, test } from 'vitest'
import { machineState, timeLeft } from '../src/lib/machines.ts'

const now = Date.parse('2026-01-01T00:00:00Z')
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString()

describe('machineState', () => {
  test('online, whenever it was last written down', () => {
    expect(machineState({ online: true, lastSeenAt: at(-600) }, now)).toBe('Online')
  })
  test.each([
    [-10, 'Offline, last seen just now'],
    [-3 * 3600, 'Offline, last seen 3h ago'],
  ])('offline %is', (seconds, text) => {
    expect(machineState({ online: false, lastSeenAt: at(seconds) }, now)).toBe(text)
  })
})

describe('timeLeft', () => {
  test.each([
    [600, '10:00'],
    [582, '9:42'],
    [61, '1:01'],
    [5, '0:05'],
    [0.4, '0:01'],
    [0, '0:00'],
    [-30, '0:00'],
  ])('%is → %s', (seconds, text) => {
    expect(timeLeft(at(seconds), now)).toBe(text)
  })
})
