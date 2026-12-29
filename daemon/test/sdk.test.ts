import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { piDriver } from '../src/agents/pi.ts'
import { loadSdk } from '../src/agents/sdk.ts'
import { markPathStale } from '../src/login-path.ts'

let dir: string
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'lunal-sdk-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test.each(['.npmrc', 'custom.ini'])('uses USERPROFILE and expands home paths in %s', async (file) => {
  const root = join(dir, 'install/lib/node_modules/thing')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(dir, file), 'prefix=~/install\n')
  writeFileSync(join(root, 'index.mjs'), 'export const version = 42')
  const env = { USERPROFILE: dir, PATH: '', npm_config_userconfig: file === '.npmrc' ? undefined : '~/custom.ini' }
  expect((await loadSdk<{ version: number }>(env, 'thing/index.mjs', 'Missing.')).version).toBe(42)
})

test('rechecks the global SDK root after a command or a missing cached entry', async () => {
  const env = { HOME: dir, PATH: dir }
  writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho root >> "$HOME/calls"\nread -r root < "$HOME/current"\necho "$root"\n', { mode: 0o755 })
  const put = (name: string, pkg: string) => {
    const root = join(dir, name)
    mkdirSync(join(root, pkg), { recursive: true })
    writeFileSync(join(root, pkg, 'index.mjs'), 'export const version = ' + JSON.stringify(name))
    writeFileSync(join(dir, 'current'), root + '\n')
  }
  const version = async (pkg: string) => (await loadSdk<{ version: string }>(env, pkg + '/index.mjs', 'Missing.')).version
  put('one', 'first')
  expect(await version('first')).toBe('one')
  put('two', 'first')
  markPathStale()
  expect(await version('first')).toBe('two')
  put('three', 'other')
  expect(await Promise.all([version('other'), version('other')])).toEqual(['three', 'three'])
  expect(readFileSync(join(dir, 'calls'), 'utf8')).toBe('root\nroot\nroot\n')
})

test('an updated SDK is loaded beside the one in use, and a missing update falls back to it', async () => {
  const put = (prefix: string, version: string) => {
    const root = join(dir, prefix, 'lib/node_modules')
    mkdirSync(join(root, 'thing'), { recursive: true })
    writeFileSync(join(root, 'thing/index.mjs'), `export const version = '${version}'`)
    return root
  }
  put('global', 'old')
  const updated = put('week', 'new')
  const env = { ...process.env, npm_config_prefix: join(dir, 'global'), NPM_CONFIG_PREFIX: join(dir, 'global') }
  const version = async (extra = {}) =>
    (await loadSdk<{ version: string }>({ ...env, ...extra }, 'thing/index.mjs', 'Not installed.')).version
  expect(await version()).toBe('old')
  expect(await version({ LUNAL_SDK_ROOT: updated })).toBe('new')
  expect(await version({ LUNAL_SDK_ROOT: join(dir, 'gone') })).toBe('old')
  await expect(loadSdk(env, 'other/index.mjs', 'Not installed.')).rejects.toThrow('Not installed.')
})

test('reads global npm prefix from ~/.npmrc without spawning npm', async () => {
  const home = join(dir, 'home')
  const prefix = join(dir, 'custom-npm')
  const root = join(prefix, 'lib/node_modules')
  mkdirSync(home, { recursive: true })
  mkdirSync(join(root, 'rcpkg'), { recursive: true })
  writeFileSync(join(home, '.npmrc'), `prefix=${prefix}\n`)
  writeFileSync(join(root, 'rcpkg/index.mjs'), `export const fromRc = true`)
  const env = { HOME: home, PATH: '' }
  const loaded = await loadSdk<{ fromRc: boolean }>(env, 'rcpkg/index.mjs', 'Missing.')
  expect(loaded.fromRc).toBe(true)
})

test('respects a custom npmrc and the last prefix in that file', async () => {
  const config = join(dir, 'custom.ini')
  for (const name of ['default', 'old', 'current']) {
    const root = join(dir, name, 'lib/node_modules/thing')
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'index.mjs'), 'export const version = ' + JSON.stringify(name))
  }
  writeFileSync(join(dir, '.npmrc'), 'prefix=' + join(dir, 'default') + '\n')
  writeFileSync(config, 'prefix=' + join(dir, 'old') + '\nprefix=' + join(dir, 'current') + '\n')
  const env = { HOME: dir, PATH: '', NPM_CONFIG_USERCONFIG: config }
  const sdk = await loadSdk<{ version: string }>(env, 'thing/index.mjs', 'Missing.')
  expect(sdk.version).toBe('current')
})

test('shares in-flight npm lookups, retries failures and refreshes on config changes', async () => {
  const config = join(dir, 'npmrc')
  const calls = join(dir, 'calls')
  writeFileSync(
    join(dir, 'npm'),
    '#!/bin/sh\necho root >> "$HOME/calls"\nread -r _ root < "$npm_config_userconfig" || exit 1\necho "$root"\n',
    { mode: 0o755 },
  )
  const env = { HOME: dir, PATH: dir, npm_config_userconfig: config }
  const version = async () => (await loadSdk<{ version: string }>(env, 'thing/index.mjs', 'Missing.')).version
  await expect(version()).rejects.toThrow('Missing.')
  for (const name of ['one', 'second']) {
    const root = join(dir, name)
    mkdirSync(join(root, 'thing'), { recursive: true })
    writeFileSync(join(root, 'thing/index.mjs'), 'export const version = ' + JSON.stringify(name))
    writeFileSync(config, '# ' + root + '\n')
    expect(await Promise.all([version(), version(), version()])).toEqual([name, name, name])
    expect(await version()).toBe(name)
  }
  expect(readFileSync(calls, 'utf8')).toBe('root\nroot\nroot\n')
})

test.each(['user', 'global'])('the %s npmrc can select different roots for concurrent agents', async (kind) => {
  const global = kind === 'global' ? join(dir, 'globalrc') : undefined
  writeFileSync(global ?? join(dir, '.npmrc'), 'prefix=$' + '{INSTALL_ROOT}\n')
  writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho "$INSTALL_ROOT/lib/node_modules"\n', { mode: 0o755 })
  const versions = await Promise.all(
    ['one', 'two'].map(async (name) => {
      const prefix = join(dir, name)
      const root = join(prefix, 'lib/node_modules/thing')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'index.mjs'), 'export const version = ' + JSON.stringify(name))
      const sdk = await loadSdk<{ version: string }>(
        { HOME: dir, PATH: dir, INSTALL_ROOT: prefix, NPM_CONFIG_GLOBALCONFIG: global },
        'thing/index.mjs',
        'Missing.',
      )
      return sdk.version
    }),
  )
  expect(versions).toEqual(['one', 'two'])
})

test.each([
  ['mixed prefix', { Npm_Config_Prefix: '/other' }, 'prefix=~/a'],
  ['conflicting prefixes', { npm_config_prefix: '~/a', NPM_CONFIG_PREFIX: '~/b' }],
  ['mixed userconfig', { Npm_Config_UserConfig: '~/custom.ini' }, 'prefix=~/a'],
  ['conflicting globalconfig', { npm_config_globalconfig: '~/custom.ini', NPM_CONFIG_GLOBALCONFIG: '~/other.ini' }],
  ['interpolated userconfig', { NPM_CONFIG_USERCONFIG: '${SELECTED}/config', NPM_CONFIG_GLOBALCONFIG: '~/custom.ini' }],
  ['npmrc section', {}, '[other]\nprefix=~/a'],
  ['quoted npmrc key', {}, 'prefix=~/a\n"prefix"=~/b'],
  ['globalconfig in npmrc', {}, 'globalconfig=${SELECTED}/config'],
  ['wrapper environment', {}],
] as const)('lets npm resolve %s independently for each agent', async (_, overrides, contents) => {
  for (const name of ['a', 'b']) {
    const root = join(dir, name, 'lib/node_modules/thing')
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'index.mjs'), 'export const version = ' + JSON.stringify(name))
  }
  // The stub stands in for npm's config parser or a version manager wrapper.
  writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho "$HOME/$SELECTED/lib/node_modules"\n', { mode: 0o755 })
  writeFileSync(join(dir, 'custom.ini'), 'prefix=~/a\n')
  if (contents) writeFileSync(join(dir, '.npmrc'), contents + '\n')
  const version = async (selected: string) => {
    const env = { HOME: dir, PATH: dir, ...overrides, SELECTED: selected }
    return (await loadSdk<{ version: string }>(env, 'thing/index.mjs', 'Missing.')).version
  }
  expect(await version('a')).toBe('a')
  expect(await version('b')).toBe('b')
  expect(await Promise.all([version('b'), version('a')])).toEqual(['b', 'a'])
})

test('Pi uses the requested SDK without leaving its location in the next discovery environment', async () => {
  const root = join(dir, '@mariozechner/pi-coding-agent/dist')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'index.js'), 'export function getAgentDir() { throw new Error("fixture loaded") }')
  const env = { LUNAL_SDK_ROOT: dir, Npm_Config_Prefix: dir, NPM_CONFIG_USERCONFIG: join(dir, 'custom.ini') }
  for (const key of [...Object.keys(env), 'PI_CODING_AGENT_DIR']) vi.stubEnv(key, undefined)
  const driver = piDriver({ cwd: dir, env })
  try {
    await expect(driver.discover!(() => {})).rejects.toThrow('fixture loaded')
    for (const key of Object.keys(env)) expect(process.env[key]).toBeUndefined()
  } finally {
    driver.close()
    vi.unstubAllEnvs()
  }
})

test('overlapping and failed Pi lookups use only inherited settings, the current PATH and their own overrides', async () => {
  vi.resetModules()
  const { piDriver } = await import('../src/agents/pi.ts')
  for (const key of Object.keys(process.env)) {
    if (/^npm_config_/i.test(key)) vi.stubEnv(key, undefined)
  }
  vi.stubEnv('HOME', dir)
  vi.stubEnv('PATH', dir)
  vi.stubEnv('LUNAL_SDK_ROOT', undefined)
  vi.stubEnv('PI_CODING_AGENT_DIR', undefined)
  vi.stubEnv('SDK_SELECTOR', 'inherited')
  vi.stubEnv('SDK_EXTRA', undefined)
  try {
    writeFileSync(join(dir, '.npmrc'), 'globalconfig=${SDK_SELECTOR}.rc\n')
    for (const name of ['inherited', 'override', 'fresh']) {
      const root = join(dir, name, '@mariozechner/pi-coding-agent/dist')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'index.js'), `export function getAgentDir() { throw new Error("loaded ${name}") }`)
    }
    writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho "$HOME/${SDK_EXTRA:-$SDK_SELECTOR}"\n', { mode: 0o755 })
    const discover = async (env: Record<string, string>, error: string) => {
      const driver = piDriver({ cwd: dir, env })
      try {
        await expect(driver.discover!(() => {})).rejects.toThrow(error)
      } finally {
        driver.close()
      }
    }
    await Promise.all([discover({ SDK_SELECTOR: 'override' }, 'loaded override'), discover({}, 'loaded inherited')])
    await discover({ SDK_EXTRA: 'missing' }, 'Pi isn’t installed')
    await discover({}, 'loaded inherited')
    writeFileSync(join(dir, 'fresh/npm'), '#!/bin/sh\necho "$HOME/fresh"\n', { mode: 0o755 })
    vi.stubEnv('PATH', join(dir, 'fresh'))
    await discover({ PATH: dir }, 'loaded inherited')
    await discover({}, 'loaded fresh')
  } finally {
    vi.unstubAllEnvs()
  }
})
