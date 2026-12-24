import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../dist/main.js', import.meta.url))
const isWindows = process.platform === 'win32'

const createSandbox = (scriptBody) => {
  const root = mkdtempSync(join(tmpdir(), 'lunal-sigint-test-'))
  const binDir = join(root, 'bin')
  const workTmp = join(root, 'tmp')

  mkdirSync(binDir, { recursive: true })
  mkdirSync(workTmp, { recursive: true })

  if (isWindows) {
    const cmdShim = join(binDir, 'gemini.cmd')
    writeFileSync(cmdShim, `@echo off\r\nping -n 10 127.0.0.1 >nul\r\n`)
  } else {
    const stubAgent = join(binDir, 'gemini')
    writeFileSync(stubAgent, scriptBody ?? `#!/usr/bin/env node\nsetInterval(() => {}, 1000)\n`)
    chmodSync(stubAgent, 0o755)
  }

  const pathSep = isWindows ? ';' : ':'
  const env = {
    ...process.env,
    PATH: `${binDir}${pathSep}${process.env.PATH ?? ''}`,
    TMPDIR: workTmp,
    TMP: workTmp,
    TEMP: workTmp,
  }

  return {
    workTmp,
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

const waitForLoginDir = async (dir) => {
  for (let i = 0; i < 60; i++) {
    const matches = readdirSync(dir).filter((name) => name.startsWith('lunal-login-'))
    if (matches.length > 0) return matches[0]
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50))
  }
  throw new Error('Timed out waiting for lunal-login-* temp directory')
}

const waitForClose = (child) =>
  new Promise((resolveClose, rejectClose) => {
    child.once('error', rejectClose)
    child.once('close', (code, signal) => resolveClose({ code, signal }))
  })

test('single SIGINT exits 130 and removes temp directory', { skip: isWindows }, async (t) => {
  const { workTmp, env, cleanup } = createSandbox()
  t.after(cleanup)

  const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  await waitForLoginDir(workTmp)
  child.kill('SIGINT')

  const { code } = await waitForClose(child)
  assert.equal(code, 130)
  assert.doesNotMatch(stderr, /Sign-in didn’t finish/)
  assert.equal(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-')).length, 0)
})

test('double SIGINT during cleanup still exits 130 and removes temp directory', { skip: isWindows }, async (t) => {
  const { workTmp, env, cleanup } = createSandbox()
  t.after(cleanup)

  const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
  await waitForLoginDir(workTmp)

  child.kill('SIGINT')
  setTimeout(() => child.kill('SIGINT'), 20)

  const { code } = await waitForClose(child)
  assert.equal(code, 130)
  assert.equal(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-')).length, 0)
})

test('SIGTERM exits 143 and removes temp directory', { skip: isWindows }, async (t) => {
  const { workTmp, env, cleanup } = createSandbox()
  t.after(cleanup)

  const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
  await waitForLoginDir(workTmp)
  child.kill('SIGTERM')

  const { code } = await waitForClose(child)
  assert.equal(code, 143)
  assert.equal(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-')).length, 0)
})

test('until path succeeds when agent exits 143 on SIGTERM after saving login', { skip: isWindows }, async (t) => {
  const { workTmp, env, cleanup } = createSandbox(`#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.env.GEMINI_CLI_HOME, '.gemini')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'oauth_creds.json'), JSON.stringify({ refresh_token: 'test-token-123' }))

process.on('SIGTERM', () => process.exit(143))
setInterval(() => {}, 1000)
`)
  t.after(cleanup)

  const child = spawn(process.execPath, [CLI, 'login', 'gemini', '--no-copy'], { env })
  let stdout = ''
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString()
  })

  const { code } = await waitForClose(child)
  assert.equal(code, 0)
  assert.match(stdout, /test-token-123/)
  assert.equal(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-')).length, 0)
})

test('agent exiting on its own on SIGINT still exits 130 and removes temp directory', { skip: isWindows }, async (t) => {
  const { workTmp, env, cleanup } = createSandbox(`#!/usr/bin/env node
process.on('SIGINT', () => process.exit(130))
setInterval(() => {}, 1000)
`)
  t.after(cleanup)

  const child = spawn(process.execPath, [CLI, 'login', 'gemini'], { env })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  await waitForLoginDir(workTmp)
  child.kill('SIGINT')

  const { code } = await waitForClose(child)
  assert.equal(code, 130)
  assert.doesNotMatch(stderr, /Sign-in didn’t finish/)
  assert.equal(readdirSync(workTmp).filter((name) => name.startsWith('lunal-login-')).length, 0)
})
