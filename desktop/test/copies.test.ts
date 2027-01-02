import { describe, expect, test } from 'vitest'
import { copyKey, copyPath, copyState, hashOf, type Copy } from '../src/copies.ts'

const copy = (path: string, base = '', settled = base): Copy => ({
  taskId: 't1',
  path,
  base: hashOf(base),
  settled: hashOf(settled),
  openedAt: 0,
})

test('a copy stays inside its task’s folder', () => {
  expect(copyKey('t1', 'src/app.ts', {})).toBe('t1/src/app.ts')
  for (const path of ['../x', 'a/../../x', '/etc/passwd', 'a//b', './a', 'a/', '', 'a\0b', 5]) expect(copyKey('t1', path, {})).toBeNull()
  for (const task of ['..', 'a/b', '', '.', null]) expect(copyKey(task, 'a.ts', {})).toBeNull()
  expect(copyPath('/root', 't1/src/né w.ts')).toBe('/root/t1/src/né w.ts')
})

test('a copy has a name Windows takes too', () => {
  expect(copyKey('t1', 'a:b/..\\c?.ts', {})).toBe('t1/a%3ab/..%5cc%3f.ts')
  expect(copyKey('t1', 'docs./aux.ts', {})).toBe('t1/docs%2e/%61ux.ts')
  expect(copyKey('t1', 'console.ts', {})).toBe('t1/console.ts')
})

describe('two files that are one place on a Mac’s or a PC’s disk', () => {
  const copies = { 't1/src/Foo.ts': copy('src/Foo.ts') }

  test('get a place each', () => {
    const other = copyKey('t1', 'src/foo.ts', copies)!
    expect(other).toMatch(/^t1\/~[\da-f]{8}\/src\/foo\.ts$/)
    // The same one the next time, whatever else is there by then.
    expect(copyKey('t1', 'src/foo.ts', { ...copies, [other]: copy('src/foo.ts') })).toBe(other)
    expect(copyKey('t1', 'src/Foo.ts', { ...copies, [other]: copy('src/foo.ts') })).toBe('t1/src/Foo.ts')
  })

  test('also when one is a folder now', () => expect(copyKey('t1', 'src/foo.ts/index.ts', copies)).toMatch(/^t1\/~/))

  test('only in the same task', () => expect(copyKey('t2', 'src/foo.ts', copies)).toBe('t2/src/foo.ts'))
})

describe('copyState', () => {
  test('a copy with nothing new in it can be replaced', () => {
    expect(copyState(undefined, null, 'new')).toBe('replace')
    expect(copyState(copy('a', 'old'), null, 'new')).toBe('replace')
    expect(copyState(copy('a', 'old'), 'old', 'new')).toBe('replace')
  })

  test('edits the task doesn’t have can’t', () => {
    expect(copyState(copy('a', 'old'), 'mine', 'new')).toBe('unsaved')
    expect(copyState(copy('a', 'old', 'mine'), 'mine', 'new')).toBe('kept')
  })

  test('edits the task has by now can', () => expect(copyState(copy('a', 'old', 'mine'), 'mine', 'mine')).toBe('replace'))
})
