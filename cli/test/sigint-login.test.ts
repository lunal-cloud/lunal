import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const CLI = fileURLToPath(new URL('../dist/main.js', import.meta.url))
const isWindows = process.platform === 'win32'

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

const createSandbox = (scriptBody?: string) => {
  const root = mkdtempSync(join(tmpdir(), 'lunal-sigint-test-'))
  const binDir = join(root, 'bin')
  const workTmp = join(root, 'tmp')

  mkdirSync(binDir, { recursive: true })
  mkdirSync(workTmp, { recursive: true })

  const stubAgent = join(binDir, 'gemini')
  writeFileSync(stubAgent, scriptBody ?? `#!/usr/bin/env node\nsetInterval(() => {}, 1000)\n`)
  chmodSync(stubAgent, 0o755)

  cleanups.push(() => rmSync(root, { recursive: true, force: true }))

  return {
    workTmp,
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      TMPDIR: workTmp,
      TMP: workTmp,
      TEMP: workTmp,
    },
  }
}

const waitForLoginDir = async (dir: string) => {
  for (let i = 0; i < 60; i++) {
    const matches = readdirSync(dir).filter((name) => name.startsWith('lunal-login-'))
    if (matches.length > 0) return matches[0]
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('Timed out waiting for lunal-login-* temp directory')
}

const waitForClose = (child: ReturnType<typeof spawn>) =>
  new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })

describe.skipIf(isWindows)('lunal-cli login signal cleanup', () => {
  it('single SIGINT exits 130 and removes temp directory', async () => {
    const { workTmp, env } = createSandbox()
    const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
    let stderr = ''
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    await waitForLoginDir(workTmp)
    child.kill('SIGINT')

    const { code } = await waitForClose(child)
    expect(code).toBe(130)
    expect(stderr).not.toMatch(/Sign-in didn’t finish/)
    expect(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-'))).toHaveLength(0)
  })

  it('double SIGINT during cleanup still exits 130 and removes temp directory', async () => {
    const { workTmp, env } = createSandbox(`#!/usr/bin/env node
process.on('SIGTERM', () => setTimeout(() => process.exit(143), 200))
setInterval(() => {}, 1000)
`)
    const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
    await waitForLoginDir(workTmp)

    child.kill('SIGINT')
    setTimeout(() => child.kill('SIGINT'), 20)

    const { code } = await waitForClose(child)
    expect(code).toBe(130)
    expect(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-'))).toHaveLength(0)
  })

  it('SIGTERM exits 143 and removes temp directory', async () => {
    const { workTmp, env } = createSandbox()
    const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
    await waitForLoginDir(workTmp)
    child.kill('SIGTERM')

    const { code } = await waitForClose(child)
    expect(code).toBe(143)
    expect(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-'))).toHaveLength(0)
  })

  it('until path succeeds when agent exits 143 on SIGTERM after saving login', async () => {
    const { workTmp, env } = createSandbox(`#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.env.GEMINI_CLI_HOME, '.gemini')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'oauth_creds.json'), JSON.stringify({ refresh_token: 'test-token-123' }))

process.on('SIGTERM', () => process.exit(143))
setInterval(() => {}, 1000)
`)
    const child = spawn(process.execPath, [CLI, 'login', 'gemini', '--no-copy'], { env })
    let stdout = ''
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString()
    })

    const { code } = await waitForClose(child)
    expect(code).toBe(0)
    expect(stdout).toMatch(/test-token-123/)
    expect(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-'))).toHaveLength(0)
  })

  it('agent exiting on its own on SIGINT still exits 130 and removes temp directory', async () => {
    const { workTmp, env } = createSandbox(`#!/usr/bin/env node
process.on('SIGINT', () => process.exit(130))
setInterval(() => {}, 1000)
`)
    const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env, detached: true })
    let stderr = ''
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    await waitForLoginDir(workTmp)
    process.kill(-child.pid!, 'SIGINT')

    const { code } = await waitForClose(child)
    expect(code).toBe(130)
    expect(stderr).not.toMatch(/Sign-in didn’t finish/)
    expect(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-'))).toHaveLength(0)
  })
})
