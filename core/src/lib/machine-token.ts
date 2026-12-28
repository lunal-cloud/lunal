import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/*
 * The secrets of self-hosted machines: the code that pairs one, and the token
 * its worker connects with, `<machineId>.<32 random bytes>`. Only their
 * SHA-256 is stored; both are random enough that a plain hash can't be guessed.
 */

/** No 0/O, 1/I/L or U: a code may be read off one screen and typed on another. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const TOKEN = /^([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{43}$/

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

export const newMachineToken = (machineId: string) => {
  const token = `${machineId}.${randomBytes(32).toString('base64url')}`
  return { token, hash: sha256(token) }
}

/** The machine a token says it's for, and its hash to check; null for anything that isn't a token. */
export const parseMachineToken = (token: string) => {
  const machineId = TOKEN.exec(token)?.[1]
  return machineId ? { machineId, hash: sha256(token) } : null
}

export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** A new pairing code, as shown: XXXXX-XXXXX. */
export const newPairingCode = () => {
  const code = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
  return `${code.slice(0, 5)}-${code.slice(5)}`
}

export const pairingCodeHash = (code: string) => sha256(code.replace(/[\s-]/g, '').toUpperCase())
