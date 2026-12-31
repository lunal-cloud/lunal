import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const CLI = fileURLToPath(new URL('../dist/main.js', import.meta.url))

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

/** An `opencode` that logs its arguments, and answers as the given version does. */
const V1 = `
if (args[0] === '--version') console.log('1.19.6')
else {
  mkdirSync(join(process.env.XDG_DATA_HOME, 'opencode'), { recursive: true })
  const plan = args[args.indexOf('-p') + 1]
  writeFileSync(join(process.env.XDG_DATA_HOME, 'opencode', 'auth.json'), JSON.stringify({ [plan]: { type: 'oauth', refresh: 'r', access: 'a', expires: 1 } }))
}`
const v2 = (credentials: unknown[]) => `
if (args[0] === '--version') console.log('opencode v2.7.0')
else if (args[1] === 'export') console.log(${JSON.stringify(JSON.stringify(credentials))})`

const login = (stub: string, choice: string, ...flags: string[]) => {
  const root = mkdtempSync(join(tmpdir(), 'lunal-opencode-test-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, 'bin')
  const tmp = join(root, 'tmp')
  const log = join(root, 'calls')
  mkdirSync(bin)
  mkdirSync(tmp)
  writeFileSync(
    join(bin, 'opencode'),
    `#!/usr/bin/env node
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
appendFileSync(process.env.STUB_LOG, JSON.stringify({ args, data: process.env.XDG_DATA_HOME, state: process.env.XDG_STATE_HOME, db: process.env.OPENCODE_DB }) + '\\n')
${stub}
`,
  )
  chmodSync(join(bin, 'opencode'), 0o755)
  const result = spawnSync(process.execPath, [CLI, 'login', 'opencode', '--no-copy', ...flags], {
    input: `${choice}\n`,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, TMPDIR: tmp, STUB_LOG: log },
  })
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { args: string[]; data: string; state?: string; db?: string })
    : []
  return { ...result, calls, tmp, left: readdirSync(tmp) }
}

describe.skipIf(process.platform === 'win32')('lunal-cli login opencode', () => {
  it.each([
    [[], 'ChatGPT Pro/Plus (browser)'],
    [['--device'], 'ChatGPT Pro/Plus (headless)'],
  ])('version 1 keeps its flags and auth.json (%j)', (flags, method) => {
    const { status, stdout, calls } = login(V1, '1', ...flags)
    expect(status).toBe(0)
    expect(calls.at(-1)?.args).toEqual(['auth', 'login', '-p', 'openai', '-m', method])
    expect(JSON.parse(stdout)).toEqual({ openai: { type: 'oauth', refresh: 'r', access: 'a', expires: 1 } })
  })

  it.each([
    ['1', [], 'openai', 'chatgpt-browser', { accountID: 'acc' }, { accountId: 'acc' }],
    ['1', ['--device'], 'openai', 'chatgpt-headless', undefined, {}],
    ['2', [], 'github-copilot', 'device', { enterpriseUrl: 'x.ghe.com', apiEndpoint: 'https://y' }, { enterpriseUrl: 'x.ghe.com' }],
  ])('version 2 signs in apart from this machine and prints version 1’s login (%s %j)', (choice, flags, plan, method, metadata, extra) => {
    const value = { type: 'oauth', methodID: method, refresh: 'r', access: 'a', expires: 1, metadata }
    const { status, stdout, calls, tmp, left } = login(v2([{ id: 'c', integrationID: plan, value }]), choice, ...flags)
    expect(status).toBe(0)
    expect(calls.slice(1).map((call) => call.args)).toEqual([
      ['auth', 'login', plan, '--method', method, '--standalone'],
      ['auth', 'export', plan, '--standalone'],
    ])
    for (const call of calls.slice(1)) {
      expect(call.data.startsWith(tmp)).toBe(true)
      expect(call.state?.startsWith(tmp)).toBe(true)
      expect(call.db?.startsWith(tmp)).toBe(true)
    }
    expect(JSON.parse(stdout)).toEqual({ [plan]: { type: 'oauth', refresh: 'r', access: 'a', expires: 1, ...extra } })
    expect(left).toEqual([])
  })

  it('version 2 without a saved plan login fails', () => {
    const { status, stdout, stderr } = login(v2([]), '1')
    expect(status).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/didn’t save a login/)
  })
})
