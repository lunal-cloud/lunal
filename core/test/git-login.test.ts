import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { helperScript } from '../src/services/git-login.js'
import { quote } from '../src/services/repo-service.js'

/** Runs the wget fallback's path encoding from the generated helper script. */
const encodePathForWget = (path: string) => {
  const lines = helperScript('https://api.example', 'test-token').split('\n')
  const enc = lines.findIndex((line) => line.trimStart().startsWith('enc='))
  const wget = lines.findIndex((line) => line.includes('wget -qO-'))
  assert.ok(enc >= 0 && wget > enc, 'wget encode block missing from helperScript')
  const script = [`path=${quote(path)}`, ...lines.slice(enc, wget), 'printf "%s" "$enc"'].join('\n')
  return execFileSync('sh', ['-c', script], { encoding: 'utf8' })
}

test('wget fallback encodes path bytes as uppercase %XX', () => {
  assert.equal(encodePathForWget('a b&c/é'), 'a%20b%26c/%C3%A9')
})

test('wget fallback leaves unreserved path characters plain', () => {
  assert.equal(encodePathForWget('Org/Repo.v1~beta/_x'), 'Org/Repo.v1~beta/_x')
})

test('wget fallback encodes plus signs without changing slashes', () => {
  assert.equal(encodePathForWget('/a/+b'), '/a/%2Bb')
})

test('the whole helper parses as sh', () => {
  execFileSync('sh', ['-n'], { input: helperScript('https://api.example', 'test-token') })
})
