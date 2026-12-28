import { expect, test } from 'vitest'
import { parseJob } from '../src/worker/jobs.js'

const create = {
  sandboxId: 'abc',
  image: 'ghcr.io/x/sandbox:latest',
  cpus: 2,
  memoryGB: 8,
  env: { A: 'x' },
  timeoutMs: 1000,
  onIdle: 'stop',
}

test('takes the five jobs as they are', () => {
  expect(parseJob('create', create)).toEqual({ name: 'create', params: create })
  expect(parseJob('exec', { externalId: 'lunal-abc', command: 'ls', cwd: '/x', env: {}, timeoutMs: 5 }).name).toBe('exec')
  for (const name of ['state', 'destroy']) expect(parseJob(name, { externalId: 'lunal-abc' }).name).toBe(name)
  expect(parseJob('keepAwake', { externalId: 'lunal-abc', timeoutMs: 5 }).name).toBe('keepAwake')
})

test.each([
  ['a job there isn’t', 'shell', {}],
  ['a name off the prototype', 'constructor', {}],
  ['no params', 'state', null],
  ['a field it doesn’t know', 'create', { ...create, privileged: true }],
  ['an image that reads as an option', 'create', { ...create, image: '--privileged' }],
  ['an image with a space', 'create', { ...create, image: 'a b' }],
  ['a sandbox id that could be a path', 'create', { ...create, sandboxId: '../x' }],
  ['a container that isn’t Lunal’s', 'destroy', { externalId: 'postgres' }],
  ['a container name that reads as an option', 'destroy', { externalId: '--force' }],
  ['a variable name with =', 'create', { ...create, env: { 'A=B': 'x' } }],
  ['a variable that isn’t text', 'create', { ...create, env: { A: 1 } }],
  ['no CPUs', 'create', { ...create, cpus: 0 }],
  ['a negative time', 'keepAwake', { externalId: 'lunal-abc', timeoutMs: -1 }],
  ['another idle rule', 'create', { ...create, onIdle: 'keep' }],
  ['a relative folder', 'exec', { externalId: 'lunal-abc', command: 'ls', cwd: '-x', timeoutMs: 5 }],
])('refuses %s', (_, name, params) => {
  expect(() => parseJob(name, params)).toThrow(expect.objectContaining({ code: 'invalid_request' }))
})
