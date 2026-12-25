import { describe, expect, it, vi } from 'vitest'
import { claudeToken, readWindowsTokenInput, runClaudeInTerminal } from '../src/claude-login.js'

const VALID_TOKEN = `sk-ant-oat01-${'a'.repeat(95)}`

describe('claudeToken', () => {
  it('extracts a full token from ANSI-wrapped setup-token output', () => {
    const raw = `\x1b[32m${VALID_TOKEN}\x1b[0m\nStore this token securely.`
    expect(claudeToken(raw)).toBe(VALID_TOKEN)
  })

  it('extracts a token pasted across multiple wrapped lines', () => {
    const part1 = VALID_TOKEN.slice(0, 60)
    const part2 = VALID_TOKEN.slice(60)
    expect(claudeToken(`${part1}\n${part2}\nStore this token securely.`)).toBe(VALID_TOKEN)
  })

  it('rejects cut-off token fragments that are too short', () => {
    expect(claudeToken('sk-ant-oat01-shortfragment1234567890')).toBeNull()
  })

  it('returns null when no valid token is present', () => {
    expect(claudeToken('not-a-token')).toBeNull()
  })
})

describe('readWindowsTokenInput', () => {
  it('reads from clipboard when user presses Enter on an empty line', async () => {
    const readLine = vi.fn(async () => '')
    const readClipboard = vi.fn(() => VALID_TOKEN)

    const result = await readWindowsTokenInput(readLine, readClipboard)
    expect(readClipboard).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ output: VALID_TOKEN, fromClipboard: true })
  })

  it('joins multi-line pasted tokens until a blank line or Store this token', async () => {
    const part1 = VALID_TOKEN.slice(0, 55)
    const part2 = VALID_TOKEN.slice(55)
    const lines = [part1, part2, 'Store this token securely.']
    const readLine = vi.fn(async () => lines.shift() ?? null)
    const readClipboard = vi.fn(() => 'unused')

    const result = await readWindowsTokenInput(readLine, readClipboard)
    expect(readClipboard).not.toHaveBeenCalled()
    expect(result.fromClipboard).toBe(false)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
  })
})

describe('runClaudeInTerminal (win32)', () => {
  it('runs setup-token interactively and reads the copied token on Windows', async () => {
    const runInteractive = vi.fn(async () => {})
    const readWindowsInput = vi.fn(async () => ({ output: VALID_TOKEN, fromClipboard: true }))

    const result = await runClaudeInTerminal(['claude'], ['setup-token'], {
      platform: 'win32',
      runInteractive,
      readWindowsInput,
    })

    expect(runInteractive).toHaveBeenCalledWith(['claude'], ['setup-token'])
    expect(readWindowsInput).toHaveBeenCalledTimes(1)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
    expect(result.fromClipboard).toBe(true)
  })

  it('propagates failure if interactive setup-token exits non-zero on Windows', async () => {
    const runInteractive = vi.fn(async () => {
      throw new Error('Sign-in didn’t finish (exit 1).')
    })
    const readWindowsInput = vi.fn(async () => ({ output: 'unused', fromClipboard: false }))

    await expect(
      runClaudeInTerminal(['claude'], ['setup-token'], {
        platform: 'win32',
        runInteractive,
        readWindowsInput,
      }),
    ).rejects.toThrow('Sign-in didn’t finish (exit 1).')
    expect(readWindowsInput).not.toHaveBeenCalled()
  })
})
