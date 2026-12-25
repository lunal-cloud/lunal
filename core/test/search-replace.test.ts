import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, test, vi } from 'vitest'
import { HttpError } from '../src/lib/http-error.js'

const callSandbox = vi.fn()
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox }))
vi.mock('../src/services/repo-service.ts', () => ({ quote: vi.fn(), tail: vi.fn() }))
vi.mock('../src/services/file-service.ts', () => ({
  repoOf: async () => ({ sandboxId: 'box', root: '/repo' }),
  cleanPath: (path: string) => path,
  absolute: (root: string, path: string) => `${root}/${path}`,
  MAX_FILE_BYTES: 1024,
}))

const { IN_SANDBOX_REPLACE_SCRIPT, replaceInFiles, searchQuery } = await import('../src/services/search-service.ts')

test.each([
  ['cat', '$1:$2', '$1:$2', true],
  ['cat', '$0:$$:$&', '$0:$:cat', true],
  ['(c)(at)', '$2-$1-$$1', 'at-c-$1', true],
  ['(?<start>c)at', '$1:$2:$3:$4', 'c:$2:$3:$4', true],
  ['(?<start>c)at', "$<start>:$`:$'", "$<start>:$`:$'", true],
  ['(c)(x)?at', '$1[$2]$3', 'c[]$3', true],
  ['(c)at', '$10:$01', 'c0:c', true],
  ['cat', '$1:$$:$&', '$1:$$:$&', false],
] as const)('Replace All with %s and %s writes %s (regex: %s)', async (query, replace, expected, regex) => {
  callSandbox.mockReset()
  // Force the fallback, then replay the exact same inputs in the sandbox script.
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout: 'pets.txt\0' })
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('a cat and a cat').toString('base64') })

  const result = await replaceInFiles('user', 'task', { ...searchQuery.parse({ query, regex }), replace })

  expect(result).toEqual({ files: 1, replaced: 2 })
  expect(callSandbox).toHaveBeenCalledTimes(4)
  expect(callSandbox).toHaveBeenCalledWith('user', 'box', 'fs.read', { path: '/repo/pets.txt', maxBytes: 1024 })
  const [, , method, write] = callSandbox.mock.calls[3]!
  expect(method).toBe('fs.replace')
  expect(write.root).toBe('/repo')
  expect(write.path).toBe('/repo/pets.txt')
  const wanted = `a ${expected} and a ${expected}`
  expect(Buffer.from(write.base64, 'base64').toString()).toBe(wanted)

  const [, , operation, params] = callSandbox.mock.calls[0]!
  expect(operation).toBe('exec')
  const dir = mkdtempSync(join(tmpdir(), 'lunal-replace-'))
  try {
    const path = join(dir, 'pets.txt')
    writeFileSync(path, 'a cat and a cat')
    execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { ...params.env, LUNAL_ROOT: dir },
      input: 'pets.txt\0',
    })
    expect(readFileSync(path, 'utf8')).toBe(wanted)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the sandbox treats every discovered path as a single name, even with a newline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-discovery-'))
  try {
    for (const name of ['one', 'two', 'one\ntwo']) writeFileSync(join(dir, name), 'cat')
    execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog' },
      input: 'one\ntwo\0',
    })
    expect(readFileSync(join(dir, 'one\ntwo'), 'utf8')).toBe('dog')
    expect(readFileSync(join(dir, 'one'), 'utf8')).toBe('cat')
    expect(readFileSync(join(dir, 'two'), 'utf8')).toBe('cat')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const input = { ...searchQuery.parse({ query: 'cat' }), replace: 'cat!' }

test('a small literal edit needs no login shell or JS runtime', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  callSandbox.mockResolvedValueOnce({ size: 4 })
  const result = await replaceInFiles('user', 'task', { ...input, paths: ['file'] })
  expect(result).toEqual({ files: 1, replaced: 1 })
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.replace'])
})

test('an old daemon can use the sandbox script when it rejects every atomic write as unsupported', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  callSandbox.mockResolvedValueOnce({ type: 'missing' })
  callSandbox.mockRejectedValueOnce(new HttpError(502, 'daemon_unknown_method', 'Unknown method'))
  const report = { files: 1, replaced: 1, changed: ['file'], failed: ['gone'] }
  callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout: '__LUNAL_REPLACE__' + JSON.stringify(report) })
  const result = await replaceInFiles('user', 'task', { ...input, paths: ['file', 'gone'] })
  expect(result).toEqual(report)
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.read', 'fs.replace', 'exec'])
})

test('a timed-out write may have landed and is never replayed', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  callSandbox.mockRejectedValueOnce(new HttpError(504, 'daemon_timeout', 'Timed out'))
  const result = await replaceInFiles('user', 'task', { ...input, paths: ['file'] })
  expect(result).toEqual({ files: 0, replaced: 0, changed: [], failed: ['file'] })
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.replace'])
})

test('a partially written batch is never replayed, even if the daemon changed', async () => {
  callSandbox.mockReset()
  callSandbox.mockImplementation(async (_user, _box, method, { path }) => {
    if (method === 'fs.read') return { type: 'file', base64: Buffer.from('cat').toString('base64') }
    if (path === '/repo/second') throw new HttpError(502, 'daemon_unknown_method', 'Unknown method')
    return { size: 4 }
  })
  await expect(replaceInFiles('user', 'task', { ...input, paths: ['first', 'second'] })).resolves.toEqual({
    files: 1,
    replaced: 1,
    changed: ['first'],
    failed: ['second'],
  })
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.read', 'fs.replace', 'fs.replace'])
})

test('the fallback sends each regex result back to the file it came from', async () => {
  const paths = Array.from({ length: 18 }, (_, i) => String(i))
  const written = new Map<string, string>()
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockImplementation(async (_user, _box, method, { path, base64 }) => {
    if (method === 'fs.read') return { type: 'file', base64: Buffer.from(path).toString('base64') }
    written.set(path, Buffer.from(base64, 'base64').toString())
  })
  const result = await replaceInFiles('user', 'task', { ...input, paths, query: '(\\d+)', regex: true, replace: 'file-$1' })
  expect(result).toEqual({ files: paths.length, replaced: paths.length })
  for (const name of paths) expect(written.get(`/repo/${name}`)).toBe(`/repo/file-${name}`)
})

test('a stalled regex fails the queued files without writing them', async () => {
  vi.useFakeTimers()
  const stalled = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(() => {})
  try {
    const paths = ['one', 'two']
    callSandbox.mockReset()
    callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
    callSandbox.mockResolvedValue({ type: 'file', base64: Buffer.from('cat').toString('base64') })
    const result = replaceInFiles('user', 'task', { ...input, regex: true, paths })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(stalled).toHaveBeenCalledTimes(2)
    await expect(result).resolves.toEqual({ files: 0, replaced: 0, changed: [], failed: paths })
    expect(callSandbox).toHaveBeenCalledTimes(3)
  } finally {
    stalled.mockRestore()
    vi.useRealTimers()
  }
})

test('a failed fallback write or read leaves the rest of the batch and the next batch usable', async () => {
  const paths = Array.from({ length: 18 }, (_, index) => `file-${index}`)
  const failed = ['file-1', 'file-3', 'file-16']
  const changed = paths.filter((path) => !failed.includes(path))
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockImplementation(async (_user, _box, method, { path }) => {
    if (method === 'fs.read') {
      if (path === '/repo/file-3') throw new Error('read failed')
      return { type: 'file', base64: Buffer.from('cat cat').toString('base64') }
    }
    if (path === '/repo/file-1' || path === '/repo/file-16') throw new Error('write failed')
  })
  const result = await replaceInFiles('user', 'task', { ...input, paths })
  expect(result).toEqual({ files: 15, replaced: 30, changed, failed })
  expect(callSandbox).not.toHaveBeenCalledWith('user', 'box', 'fs.write', expect.anything())
})

test('an unreadable or invalid file is reported even if nothing was saved', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from([0xff, 99, 97, 116]).toString('base64') })
  callSandbox.mockRejectedValueOnce(new Error('read failed'))
  const paths = ['invalid', 'unreadable']
  await expect(replaceInFiles('user', 'task', { ...input, paths })).resolves.toEqual({
    files: 0,
    replaced: 0,
    changed: [],
    failed: paths,
  })
  expect(callSandbox).toHaveBeenCalledTimes(2)
})

test('the sandbox keeps the original on a short write and reports both earlier and later changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-partial-'))
  try {
    const paths = ['first', 'full', 'last']
    for (const name of paths) writeFileSync(join(dir, name), 'cat cat')
    chmodSync(join(dir, 'first'), 0o751)
    const failSecondWrite = `
      const io = require('node:fs');
      const write = io.writeFileSync;
      let writes = 0;
      io.writeFileSync = (file, data, options) => {
        if (++writes !== 2) return write(file, data, options);
        write(file, data.slice(0, 1), options);
        throw new Error('disk full');
      };
    `
    const stdout = execFileSync(process.execPath, ['-e', failSecondWrite + IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: JSON.stringify(paths) },
      encoding: 'utf8',
    })
    expect(JSON.parse(stdout.split('__LUNAL_REPLACE__')[1]!)).toEqual({
      files: 2,
      replaced: 4,
      changed: ['first', 'last'],
      failed: ['full'],
    })
    expect(paths.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual(['dog dog', 'cat cat', 'dog dog'])
    expect(readdirSync(dir).sort()).toEqual(paths)
    expect(statSync(join(dir, 'first')).mode & 0o777).toBe(0o751)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the sandbox leaves invalid UTF-8 and symlinks alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-links-'))
  try {
    const bytes = Buffer.from([0xff, 99, 97, 116])
    writeFileSync(join(dir, 'bad'), bytes)
    writeFileSync(join(dir, 'target'), 'cat')
    symlinkSync('target', join(dir, 'link'))
    symlinkSync('.', join(dir, 'folder'))
    const paths = ['bad', 'link', 'folder/target']
    const stdout = execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: JSON.stringify(paths) },
      encoding: 'utf8',
    })
    expect(JSON.parse(stdout.split('__LUNAL_REPLACE__')[1]!)).toEqual({ files: 0, replaced: 0, changed: [], failed: paths })
    expect(readFileSync(join(dir, 'bad'))).toEqual(bytes)
    expect(readFileSync(join(dir, 'target'), 'utf8')).toBe('cat')
    expect(statSync(join(dir, 'link')).ino).toBe(statSync(join(dir, 'target')).ino)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the fallback keeps discovered paths intact and writes each file once', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout: 'one\ntwo\0' })
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  await expect(replaceInFiles('user', 'task', input)).resolves.toEqual({ files: 1, replaced: 1 })
  expect(callSandbox).toHaveBeenCalledWith('user', 'box', 'fs.read', { path: '/repo/one\ntwo', maxBytes: 1024 })
  expect(callSandbox.mock.calls[3]![3].path).toBe('/repo/one\ntwo')
})

test.each([
  { exitCode: 0, stdout: 'incomplete' },
  { exitCode: 2, stdout: 'partial\0' },
])('never writes a partial file list from ripgrep', async (result) => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockResolvedValueOnce(result)
  await expect(replaceInFiles('user', 'task', input)).rejects.toMatchObject({ code: 'replace_failed' })
  expect(callSandbox).toHaveBeenCalledTimes(2)
})

test.each(['', '__LUNAL_REPLACE__invalid', '__LUNAL_REPLACE__{"files":-1,"replaced":"two"}'])(
  'rejects an invalid sandbox result %j',
  async (stdout) => {
    callSandbox.mockReset()
    callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout })
    await expect(replaceInFiles('user', 'task', input)).rejects.toMatchObject({ code: 'replace_failed' })
    expect(callSandbox).toHaveBeenCalledTimes(1)
  },
)

test('the fallback reads duplicate paths once even when the list is too long for a shell variable', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValue({ type: 'missing' })
  const paths = Array.from({ length: 40 }, (_, i) => 'a/'.repeat(1600) + i)
  await expect(replaceInFiles('user', 'task', { ...input, paths: [...paths, paths[0]!] })).resolves.toEqual({
    files: 0,
    replaced: 0,
    changed: [],
    failed: paths,
  })
  expect(callSandbox).toHaveBeenCalledTimes(paths.length)
  expect(callSandbox.mock.calls.every((call) => call[2] === 'fs.read')).toBe(true)
})
