import { expect, test } from 'vitest'
import { newMachineToken, newPairingCode, pairingCodeHash, parseMachineToken, sameHash } from '../src/lib/machine-token.js'

test('a token names its machine and matches only its own hash', () => {
  const { token, hash } = newMachineToken('m1')
  const parsed = parseMachineToken(token)!
  expect(parsed.machineId).toBe('m1')
  expect(sameHash(parsed.hash, hash)).toBe(true)
  expect(sameHash(parseMachineToken(newMachineToken('m1').token)!.hash, hash)).toBe(false)
  expect(token).not.toContain(hash)
})

test('anything else isn’t a token', () => {
  for (const text of ['', 'm1', 'm1.short', `.${'a'.repeat(43)}`, `m 1.${'a'.repeat(43)}`]) expect(parseMachineToken(text)).toBeNull()
})

test('a code reads easily, and works however it’s typed', () => {
  const code = newPairingCode()
  expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{5}-[2-9A-HJKMNP-TV-Z]{5}$/)
  expect(pairingCodeHash(` ${code.toLowerCase().replace('-', ' ')} `)).toBe(pairingCodeHash(code))
  expect(newPairingCode()).not.toBe(code)
})
