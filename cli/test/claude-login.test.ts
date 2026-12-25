import { describe, expect, it, vi } from 'vitest'
import { claudeToken, runClaudeInTerminal } from '../src/claude-login.js'

describe('claudeToken', () => {
  it('extracts a token from ANSI-wrapped setup-token output', () => {
    const raw = '\x1b[32msk-ant-oat01-abcdefghijklmnopqrstuvwxyz123456\x1b[0m\nStore this token securely.'
    expect(claudeToken(raw)).toBe('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz123456')
  })

  it('extracts a pasted token with surrounding whitespace', () => {
    expect(claudeToken('  sk-ant-oat01-abcdefghijklmnopqrstuvwxyz123456  \n')).toBe('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz123456')
  })

  it('returns null when no valid token is present', () => {
    expect(claudeToken('not-a-token')).toBeNull()
  })
})

describe('runClaudeInTerminal (win32)', () => {
  it('runs setup-token interactively and prompts for the printed token on Windows', async () => {
    const runInteractive = vi.fn(async () => {})
    const promptToken = vi.fn(async () => 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz123456')

    const result = await runClaudeInTerminal(['claude'], ['setup-token'], {
      platform: 'win32',
      runInteractive,
      promptToken,
    })

    expect(runInteractive).toHaveBeenCalledWith(['claude'], ['setup-token'])
    expect(promptToken).toHaveBeenCalledTimes(1)
    expect(claudeToken(result)).toBe('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz123456')
  })

  it('propagates failure if interactive setup-token exits non-zero on Windows', async () => {
    const runInteractive = vi.fn(async () => {
      throw new Error('Sign-in didn’t finish (exit 1).')
    })
    const promptToken = vi.fn(async () => 'should-not-be-called')

    await expect(
      runClaudeInTerminal(['claude'], ['setup-token'], {
        platform: 'win32',
        runInteractive,
        promptToken,
      }),
    ).rejects.toThrow('Sign-in didn’t finish (exit 1).')
    expect(promptToken).not.toHaveBeenCalled()
  })
})
