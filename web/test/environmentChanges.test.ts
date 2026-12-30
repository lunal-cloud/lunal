import { describe, expect, test } from 'vitest'
import { environmentKey, savedVarKey, type EnvironmentFields } from '../src/lib/environmentChanges'

const form: EnvironmentFields = {
  name: 'app',
  repoRows: [{ fullName: 'o/app', branch: '' }],
  setupScript: 'pnpm install',
  updateScript: '',
  startScript: '',
  newBranchPerTask: false,
  startDuringSetup: false,
  repoScripts: {},
  vars: [
    { key: 'A', value: '', saved: true, repo: '' },
    { key: 'B', value: '', saved: true, repo: 'o/app#core/.env' },
  ],
}
const names = new Map<string, string | undefined>([
  [savedVarKey('', 'A'), undefined],
  [savedVarKey('o/app#core/.env', 'B'), undefined],
])
const loaded = new Map([
  [savedVarKey('', 'A'), '1'],
  [savedVarKey('o/app#core/.env', 'B'), '2'],
])
const start = environmentKey(form, names)
const [a, b] = form.vars as [(typeof form.vars)[0], (typeof form.vars)[0]]
const changed = (change: Partial<EnvironmentFields>) => environmentKey({ ...form, ...change }, loaded) !== start

describe('whether an environment has changes to save', () => {
  test('the saved values arriving isn’t one', () => {
    expect(
      changed({
        vars: [
          { ...a, value: '1' },
          { ...b, value: '2' },
        ],
      }),
    ).toBe(false)
  })
  test('nor is an empty row, their order, or a value typed back', () => {
    expect(
      changed({
        vars: [
          { ...b, value: '2' },
          { ...a, value: '1', saved: false },
          { key: '', value: 'x', saved: false, repo: '' },
        ],
      }),
    ).toBe(false)
    expect(
      changed({ repoRows: [...form.repoRows, { fullName: '', branch: '' }], repoScripts: { 'o/app': { setup: ' ', update: '' } } }),
    ).toBe(false)
  })
  test('a value, a rename, a move, a removal or a new one is', () => {
    expect(changed({ vars: [{ ...a, value: '9' }, b] })).toBe(true)
    expect(changed({ vars: [{ ...a, key: 'A2', value: '1', saved: false }, b] })).toBe(true)
    expect(changed({ vars: [{ ...a, value: '1', saved: false, repo: 'o/app' }, b] })).toBe(true)
    expect(changed({ vars: [a] })).toBe(true)
    expect(changed({ vars: [a, b, { key: 'C', value: '', saved: false, repo: '' }] })).toBe(true)
  })
  test('so are the name, a branch, a script and where tasks work', () => {
    expect(changed({ name: 'other' })).toBe(true)
    expect(changed({ repoRows: [{ fullName: 'o/app', branch: 'dev' }] })).toBe(true)
    expect(changed({ startScript: 'pnpm dev' })).toBe(true)
    expect(changed({ newBranchPerTask: true })).toBe(true)
    expect(changed({ startDuringSetup: true })).toBe(true)
  })
})
