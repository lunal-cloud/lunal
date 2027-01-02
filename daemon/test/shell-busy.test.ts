import { expect, test } from 'vitest'
import { isAtWork } from '../src/shells.ts'

const MINUTE = 60_000
const now = 1_000 * MINUTE
const shell = (command: string | null, typed = 30, printed = 0, kind: string | null = null) =>
  isAtWork({ kind, command, typedAt: now - typed * MINUTE, printedAt: now - printed * MINUTE }, now)

test('a command someone started keeps its sandbox up while it works', () => {
  expect(shell('pnpm build && pnpm test')).toBe(true)
  // Quiet for a bit, and just started without a word yet.
  expect(shell('cargo build --release', 30, 8)).toBe(true)
  expect(shell('npm install', 1, 999)).toBe(true)
})

test('a prompt, a server and what’s been left behind don’t', () => {
  expect(shell('')).toBe(false)
  expect(shell(null)).toBe(false)
  expect(shell('pnpm dev')).toBe(false)
  expect(shell('docker compose up')).toBe(false)
  expect(shell('make everything', 30, 0, 'start')).toBe(false)
  // An editor left open, and something printing for hours.
  expect(shell('vim notes.txt', 30, 20)).toBe(false)
  expect(shell('ping 1.1.1.1', 121)).toBe(false)
  // Nobody typed it: started again with the sandbox.
  expect(isAtWork({ kind: null, command: 'top', typedAt: 0, printedAt: now }, now)).toBe(false)
})
