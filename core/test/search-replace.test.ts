import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'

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
] as const)('Replace All with %s and %s writes %s', async (query, replace, expected, regex) => {
  callSandbox.mockReset()
  // Force the fallback, then replay the exact same inputs in the sandbox script.
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('a cat and a cat').toString('base64') })

  const result = await replaceInFiles('user', 'task', { ...searchQuery.parse({ query, regex }), replace, paths: ['pets.txt'] })

  expect(result).toEqual({ files: 1, replaced: 2 })
  expect(callSandbox).toHaveBeenCalledTimes(3)
  expect(callSandbox).toHaveBeenCalledWith('user', 'box', 'fs.read', { path: '/repo/pets.txt', maxBytes: 1024 })
  const [, , method, write] = callSandbox.mock.calls[2]!
  expect(method).toBe('fs.write')
  expect(write.path).toBe('/repo/pets.txt')
  const wanted = `a ${expected} and a ${expected}`
  expect(Buffer.from(write.base64, 'base64').toString()).toBe(wanted)

  const [, , operation, params] = callSandbox.mock.calls[0]!
  expect(operation).toBe('exec')
  const dir = mkdtempSync(join(tmpdir(), 'lunal-replace-'))
  try {
    const path = join(dir, 'pets.txt')
    writeFileSync(path, 'a cat and a cat')
    execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], { cwd: dir, env: { ...params.env, LUNAL_ROOT: dir } })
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
  await expect(replaceInFiles('user', 'task', { ...input, paths: [...paths, paths[0]!] })).rejects.toMatchObject({
    code: 'nothing_replaced',
  })
  expect(callSandbox).toHaveBeenCalledTimes(paths.length)
  expect(callSandbox.mock.calls.every((call) => call[2] === 'fs.read')).toBe(true)
})
