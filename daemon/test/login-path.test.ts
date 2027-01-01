import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { runCommand } from '../src/exec.ts'
import { markPathStale, withLoginPath } from '../src/login-path.ts'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lunal-path-'))
  vi.stubEnv('HOME', home)
  for (const key of Object.keys(process.env)) {
    if (/^npm_config_/i.test(key) || ['BASH_ENV', 'NVM_DIR', 'PNPM_HOME', 'PREFIX'].includes(key)) vi.stubEnv(key, undefined)
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

const processResult = (stdout: string, code = 0) => ({
  stdout: new Response(stdout).body,
  stderr: new Response('').body,
  exited: Promise.resolve(code),
  kill: vi.fn(),
})

const useBash = (profile: string) => {
  const file = join(home, '.bash_profile')
  writeFileSync(file, profile)
  vi.stubEnv('PATH', '/usr/bin:/bin')
  vi.stubGlobal('Bun', {
    spawn: (argv: string[], options: { env: NodeJS.ProcessEnv }) =>
      processResult(
        execFileSync('bash', ['--noprofile', '-c', argv[2]!], {
          env: { ...options.env, BASH_ENV: file },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      ),
  })
}

test.each(['failure', 'timeout'])('a refresh %s keeps a working PATH until the next command retries', async (kind) => {
  vi.useFakeTimers()
  vi.stubEnv('PATH', '/inherited')
  const spawn = vi
    .fn()
    .mockReturnValueOnce(processResult('\0/first\0/npm\n'))
    .mockReturnValueOnce(kind === 'failure' ? processResult('', 1) : { ...processResult(''), stdout: new ReadableStream() })
    .mockReturnValueOnce(processResult(''))
    .mockReturnValueOnce(processResult('\0/fixed\0/new\n'))
  vi.stubGlobal('Bun', { spawn })
  await withLoginPath()
  const first = process.env.PATH
  expect(first?.split(delimiter)).toContain('/npm/bin')
  markPathStale()
  const refresh = withLoginPath()
  if (kind === 'timeout') await vi.advanceTimersByTimeAsync(10_001)
  await refresh
  await withLoginPath()
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(process.env.PATH).toBe(first)
  await runCommand({ command: 'repair_profile', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/fixed')
  expect(process.env.PATH?.split(delimiter)).not.toContain('/first')
})

test('replacing a stuck shell stops it and releases all callers as soon as the new PATH is ready', async () => {
  vi.useFakeTimers()
  vi.stubEnv('PATH', '/base')
  const cancel = vi.fn()
  const kill = vi.fn()
  const spawn = vi
    .fn()
    .mockReturnValueOnce({ stdout: new ReadableStream({ cancel }), exited: new Promise(() => {}), kill })
    .mockReturnValueOnce(processResult('\0/latest\0'))
  vi.stubGlobal('Bun', { spawn })
  const old = withLoginPath()
  vi.stubEnv('PNPM_HOME', '/changed')
  await withLoginPath()
  expect(kill).toHaveBeenCalledWith('SIGKILL')
  await old
  expect(cancel).toHaveBeenCalled()
  expect(process.env.PATH?.split(delimiter)).toContain('/latest')
  expect(vi.getTimerCount()).toBe(0)
})

test('an npm failure keeps the profile PATH and falls back to the configured prefix', async () => {
  writeFileSync(join(home, '.npmrc'), 'prefix=~/global\n')
  useBash('set -eu\nexport PATH="$HOME/tools:$PATH"\nnpm() { echo /wrong; return 1; }\n')
  await withLoginPath()
  const paths = process.env.PATH?.split(delimiter)
  expect(paths).toContain(join(home, 'tools'))
  expect(paths).toContain(join(home, 'global/bin'))
  expect(paths).not.toContain('/wrong/bin')
})

test.each(['USERCONFIG', 'GLOBALCONFIG'])('edits to an npm %s exported only by the login profile refresh its prefix', async (kind) => {
  const rc = join(home, 'custom rc')
  writeFileSync(rc, 'prefix=' + home + '/red\n')
  useBash(`export NPM_CONFIG_${kind}="$HOME/custom rc"\nnpm() { sed 's/^prefix=//' "$HOME/custom rc"; }\n`)
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'red/bin'))
  writeFileSync(rc, 'prefix=' + home + '/blue\n')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'blue/bin'))
  writeFileSync(rc, 'prefix=' + home + '/green\n')
  await runCommand({ command: 'true', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'green/bin'))
})

test('commands start in a login shell with their own working directory and environment', async () => {
  const spawn = vi.fn().mockImplementation(() => processResult('done'))
  vi.stubGlobal('Bun', { spawn })
  await runCommand({ command: 'my_tool', cwd: '/repo', env: { MY_INPUT: 'one' }, timeoutMs: 1000 })
  expect(spawn).toHaveBeenCalledOnce()
  expect(spawn).toHaveBeenCalledWith(
    ['bash', '-lc', 'my_tool'],
    expect.objectContaining({ cwd: '/repo', env: expect.objectContaining({ MY_INPUT: 'one' }) }),
  )
})

test('agent starts share a PATH probe, retry failures and drop stale profile and npm entries', async () => {
  vi.useFakeTimers()
  vi.stubEnv('PATH', '/original')
  const probe = vi
    .fn()
    .mockReturnValueOnce(processResult('failure', 1))
    .mockReturnValueOnce(processResult('banner\n\0/first\0/old\n'))
    .mockReturnValueOnce(processResult('banner\n\0/first\0/new\n'))
    .mockReturnValueOnce(processResult('banner\n\0/second\0/new\n'))
  vi.stubGlobal('Bun', { spawn: probe })
  await withLoginPath()
  expect(process.env.PATH).toBe('/original')
  await withLoginPath()
  expect(probe).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(30_000)
  await Promise.all([withLoginPath(), withLoginPath()])
  await withLoginPath()
  expect(probe).toHaveBeenCalledTimes(2)
  expect(process.env.PATH?.split(delimiter)).toContain('/old/bin')
  writeFileSync(join(home, '.npmrc'), 'prefix=/new\n')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/new/bin')
  expect(process.env.PATH?.split(delimiter)).not.toContain('/old/bin')
  writeFileSync(join(home, '.bash_profile'), 'export PATH=/second\n')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/second')
  expect(process.env.PATH?.split(delimiter)).not.toContain('/first')
  expect(process.env.PATH?.split(delimiter)).toContain('/original')
  expect(probe).toHaveBeenCalledTimes(4)
})

test.each(['bash', 'nvm'])('editing the %s startup configuration refreshes the agent PATH', async (kind) => {
  const nvm = join(home, 'versions')
  mkdirSync(join(nvm, 'alias'), { recursive: true })
  vi.stubEnv('NVM_DIR', nvm)
  const file = kind === 'nvm' ? join(nvm, 'alias/default') : join(home, 'startup')
  if (kind === 'bash') vi.stubEnv('BASH_ENV', file)
  vi.stubEnv('PATH', '/original')
  const probe = vi.fn().mockReturnValueOnce(processResult('\0/first\0/npm\n')).mockReturnValueOnce(processResult('\0/changed\0/npm\n'))
  vi.stubGlobal('Bun', { spawn: probe })
  writeFileSync(file, kind === 'bash' ? 'export PATH=/first\n' : 'v20\n')
  await withLoginPath()
  await withLoginPath()
  expect(probe).toHaveBeenCalledTimes(1)
  writeFileSync(file, kind === 'bash' ? 'export PATH=/changed\n' : 'v22.1\n')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/changed')
  expect(process.env.PATH?.split(delimiter)).not.toContain('/first')
})

test('a background process holding stdout cannot stall the shared PATH lookup', async () => {
  vi.useFakeTimers()
  vi.stubEnv('PATH', '/before')
  const cancel = vi.fn()
  const kill = vi.fn()
  const spawn = vi
    .fn()
    .mockReturnValueOnce({ stdout: new ReadableStream({ cancel }), exited: Promise.resolve(0), kill })
    .mockReturnValueOnce(processResult('\0/after\0/npm\n'))
  vi.stubGlobal('Bun', { spawn })
  const pending = withLoginPath()
  await vi.advanceTimersByTimeAsync(10_001)
  expect(cancel).toHaveBeenCalled()
  await pending
  expect(process.env.PATH).toBe('/before')
  await withLoginPath()
  expect(spawn).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(30_000)
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/after')
})

test.each([0, 1])('a command exiting with %i can change a file sourced by a profile', async (code) => {
  vi.stubEnv('PATH', '/inherited')
  const spawn = vi
    .fn()
    .mockReturnValueOnce(processResult('\0/old\0/prefix\n'))
    .mockReturnValueOnce(processResult('', code))
    .mockReturnValueOnce(processResult('\0/current\0/prefix\n'))
  vi.stubGlobal('Bun', { spawn })
  await withLoginPath()
  await runCommand({ command: 'echo current > ~/.lunal/env', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/current')
  expect(process.env.PATH?.split(delimiter)).not.toContain('/old')
  expect(spawn).toHaveBeenCalledTimes(3)
})

test('earlier callers wait for the current lookup if the profile changes during a read', async () => {
  vi.stubEnv('PATH', '/base')
  vi.stubEnv('PNPM_HOME', '/first')
  let finish!: () => void
  const latest = new ReadableStream({
    start(controller) {
      finish = () => {
        controller.enqueue(new TextEncoder().encode('\0/fresh\0/npm\n'))
        controller.close()
      }
    },
  })
  const spawn = vi
    .fn()
    .mockReturnValueOnce(processResult('\0/obsolete\0/npm\n'))
    .mockReturnValueOnce({ stdout: latest, exited: Promise.resolve(0) })
  vi.stubGlobal('Bun', { spawn })
  const settled = vi.fn()
  const first = withLoginPath().then(() => settled(process.env.PATH))
  vi.stubEnv('PNPM_HOME', '/second')
  const next = withLoginPath()
  await setImmediate()
  expect(settled).not.toHaveBeenCalled()
  finish()
  await Promise.all([first, next])
  expect(settled).toHaveBeenCalledWith(process.env.PATH)
  expect(process.env.PATH?.split(delimiter)).toContain('/fresh')
  expect(process.env.PATH?.split(delimiter)).toContain('/second')
  expect(spawn).toHaveBeenCalledTimes(2)
})

test('agent starts share one npm probe until the next command, even a no-op', async () => {
  writeFileSync(join(home, 'extra'), 'export NPM_CONFIG_PREFIX="$HOME/one"\n')
  useBash('set -u\nsource "$HOME/extra"\nnpm() { echo probe >> "$HOME/calls"; echo "$NPM_CONFIG_PREFIX"; }\n')
  await withLoginPath()
  await withLoginPath()
  expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('probe\n')
  await runCommand({ command: 'true', timeoutMs: 1000 })
  await Promise.all([withLoginPath(), withLoginPath()])
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'one/bin'))
  expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('probe\nprobe\n')
  await runCommand({ command: 'echo \'export NPM_CONFIG_PREFIX="$HOME/two"\' > "$HOME/extra"', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'two/bin'))
  expect(process.env.PATH?.split(delimiter)).not.toContain(join(home, 'one/bin'))
  expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('probe\nprobe\nprobe\n')
})

test.each([
  ['node', 'command'],
  ['npm', 'command'],
  ['node', 'profile'],
  ['npm', 'profile'],
])('switching the %s symlink in the %s refreshes the global bin directory', async (tool, source) => {
  const shims = join(home, 'tool shims')
  mkdirSync(shims)
  for (const version of ['one', 'two']) {
    writeFileSync(join(shims, version), '#!/bin/sh\necho "$HOME/' + version + '"\n', { mode: 0o755 })
  }
  if (tool === 'node') writeFileSync(join(shims, 'npm'), '#!/bin/sh\nexec node\n', { mode: 0o755 })
  const switchTool = `ln -sf two "$HOME/tool shims/${tool}"`
  useBash(`set -eu
    export PATH="$HOME/tool shims:$PATH"
    if [ -f "$HOME/select-two" ]; then ${switchTool}; fi
  `)
  const run = (command: string) => runCommand({ command, timeoutMs: 1000 })
  await run(`ln -s one "$HOME/tool shims/${tool}"`)
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'one/bin'))
  await run(source === 'profile' ? 'touch "$HOME/select-two"' : switchTool)
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'two/bin'))
  expect(process.env.PATH?.split(delimiter)).not.toContain(join(home, 'one/bin'))
  await run('true')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'two/bin'))
})

test('an unchanged npm wrapper can select a new prefix after a command', async () => {
  writeFileSync(join(home, 'version'), 'one\n')
  writeFileSync(join(home, 'npm'), '#!/bin/sh\nread version < "$HOME/version"\necho "$HOME/$version"\n', { mode: 0o755 })
  useBash('export PATH="$HOME:$PATH"\n')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'one/bin'))
  await runCommand({ command: 'echo two > "$HOME/version"', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'two/bin'))
  expect(process.env.PATH?.split(delimiter)).not.toContain(join(home, 'one/bin'))
})

test('a login profile can switch the npmrc symlink during a refresh', async () => {
  for (const name of ['one', 'two']) writeFileSync(join(home, name), 'prefix=' + join(home, name) + '\n')
  useBash(`set -eu
    if [ -f "$HOME/select-two" ]; then ln -sf two "$HOME/.npmrc"; fi
    npm() { sed 's/^prefix=//' "$HOME/.npmrc"; }
  `)
  await runCommand({ command: 'ln -s one "$HOME/.npmrc"', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'one/bin'))
  await runCommand({ command: 'touch "$HOME/select-two"', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'two/bin'))
  expect(process.env.PATH?.split(delimiter)).not.toContain(join(home, 'one/bin'))
})
