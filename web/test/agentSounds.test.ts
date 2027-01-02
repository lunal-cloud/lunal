import { afterEach, expect, test, vi } from 'vitest'
import { agentSoundsOn, setAgentSounds } from '../src/lib/agentSounds.ts'

afterEach(() => vi.unstubAllGlobals())

test('on until turned off, in whichever tab', () => {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  })
  expect(agentSoundsOn()).toBe(true)
  setAgentSounds(false)
  expect(agentSoundsOn()).toBe(false)
  // Another tab turned it on again.
  for (const key of saved.keys()) saved.set(key, 'on')
  expect(agentSoundsOn()).toBe(true)
})
