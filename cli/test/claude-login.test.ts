import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { CancelledError, claudeToken, promptWindowsToken, readWindowsTokenInput, runClaudeInTerminal } from '../src/claude-login.js'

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

  it('does not append unrelated trailing lines after the token', () => {
    expect(claudeToken(`${VALID_TOKEN}\nUse this token in CI\nmore text`)).toBe(VALID_TOKEN)
  })

  it('extracts token from full setup-token output with blank lines before the token', () => {
    const raw = `Your OAuth token (valid for 1 year):\n\n${VALID_TOKEN}\n\nStore this token securely.`
    expect(claudeToken(raw)).toBe(VALID_TOKEN)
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

  it('fails fast after settle timeout on a bad paste without hanging or cancelling', async () => {
    const readLine = vi.fn().mockResolvedValueOnce('sk-ant-oat01-short').mockResolvedValueOnce(null)
    const readClipboard = vi.fn(() => 'unused')

    const result = await readWindowsTokenInput(readLine, readClipboard, 10)
    expect(result).toEqual({ output: 'sk-ant-oat01-short', fromClipboard: false })
    expect(claudeToken(result.output)).toBeNull()
    expect(readClipboard).not.toHaveBeenCalled()
  })

  it('captures full setup-token output with a blank line before the token', async () => {
    const lines = ['Your OAuth token:', '', VALID_TOKEN, '', 'Store this token securely.']
    const readLine = vi.fn(async () => lines.shift() ?? null)
    const readClipboard = vi.fn(() => 'unused')

    const result = await readWindowsTokenInput(readLine, readClipboard, 10)
    expect(result.fromClipboard).toBe(false)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
  })

  it('cancels on EOF (null) without reading the clipboard', async () => {
    const readLine = vi.fn(async () => null)
    const readClipboard = vi.fn(() => VALID_TOKEN)

    await expect(readWindowsTokenInput(readLine, readClipboard)).rejects.toBeInstanceOf(CancelledError)
    expect(readClipboard).not.toHaveBeenCalled()
  })

  it('finishes after settle timeout on a single-line token paste without a second Enter', async () => {
    const readLine = vi.fn().mockResolvedValueOnce(VALID_TOKEN).mockResolvedValueOnce(null)
    const readClipboard = vi.fn(() => 'unused')

    const result = await readWindowsTokenInput(readLine, readClipboard, 10)
    expect(readLine).toHaveBeenCalledTimes(2)
    expect(readClipboard).not.toHaveBeenCalled()
    expect(result.fromClipboard).toBe(false)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
  })

  it('joins multi-line pasted tokens and finishes after settle timeout', async () => {
    const part1 = VALID_TOKEN.slice(0, 55)
    const part2 = VALID_TOKEN.slice(55)
    const lines = [part1, part2]
    const readLine = vi.fn(async () => lines.shift() ?? null)
    const readClipboard = vi.fn(() => 'unused')

    const result = await readWindowsTokenInput(readLine, readClipboard, 10)
    expect(readLine).toHaveBeenCalledTimes(3)
    expect(readClipboard).not.toHaveBeenCalled()
    expect(result.fromClipboard).toBe(false)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
  })
})

describe('promptWindowsToken (live stream)', () => {
  it('cancels with exitCode 130 on Ctrl+C (\\x03 on TTY) without reading clipboard', async () => {
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: vi.fn(),
    })
    const output = new PassThrough()
    const readClipboard = vi.fn(() => VALID_TOKEN)

    const promise = promptWindowsToken({ input, output, readClipboard })
    input.write('\x03')

    await expect(promise).rejects.toMatchObject({ exitCode: 130 })
    expect(readClipboard).not.toHaveBeenCalled()
  })

  it('returns bad paste text when piped stdin ends instead of cancelling with 130', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const readClipboard = vi.fn(() => VALID_TOKEN)

    const promise = promptWindowsToken({ input, output, readClipboard, pasteSettleMs: 10 })
    input.end('sk-ant-oat01-short\n')

    const result = await promise
    expect(result).toEqual({ output: 'sk-ant-oat01-short', fromClipboard: false })
    expect(claudeToken(result.output)).toBeNull()
    expect(readClipboard).not.toHaveBeenCalled()
  })

  it('finishes immediately after a single-line paste', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const readClipboard = vi.fn(() => 'unused')

    const promise = promptWindowsToken({ input, output, readClipboard, pasteSettleMs: 10 })
    input.write(`${VALID_TOKEN}\n`)

    const result = await promise
    expect(result.fromClipboard).toBe(false)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
    expect(readClipboard).not.toHaveBeenCalled()
  })

  it('captures a 108-char token wrapped at 100 columns (100/8 split)', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const readClipboard = vi.fn(() => 'unused')
    const line1 = VALID_TOKEN.slice(0, 100)
    const line2 = VALID_TOKEN.slice(100)

    const promise = promptWindowsToken({ input, output, readClipboard, pasteSettleMs: 20 })
    input.write(`${line1}\n${line2}\n`)

    const result = await promise
    expect(result.fromClipboard).toBe(false)
    expect(claudeToken(result.output)).toBe(VALID_TOKEN)
    expect(readClipboard).not.toHaveBeenCalled()
  })

  it('detects dirty clipboard with extra text so caller re-copies cleaned token', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const dirtyClipboard = `${VALID_TOKEN}\nStore this token securely.\r\n`
    const readClipboard = vi.fn(() => dirtyClipboard)

    const promise = promptWindowsToken({ input, output, readClipboard })
    input.write('\n')

    const result = await promise
    const token = claudeToken(result.output)
    expect(result.fromClipboard).toBe(true)
    expect(token).toBe(VALID_TOKEN)
    expect(result.output.trim() === token).toBe(false)
  })

  it('skips redundant copy when clipboard already holds only the clean token', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const cleanClipboard = `${VALID_TOKEN}\r\n`
    const readClipboard = vi.fn(() => cleanClipboard)

    const promise = promptWindowsToken({ input, output, readClipboard })
    input.write('\n')

    const result = await promise
    const token = claudeToken(result.output)
    expect(result.fromClipboard).toBe(true)
    expect(token).toBe(VALID_TOKEN)
    expect(result.output.trim() === token).toBe(true)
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
