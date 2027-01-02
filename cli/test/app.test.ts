import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test, vi } from 'vitest'
import { Composer } from '../src/app/composer.js'
import { Picker } from '../src/app/overlays.js'
import { fromEnvFile, toEnvFile } from '../src/env-file.js'
import { diffTexts, parseDiff } from '../src/tui/code.js'
import type { Key } from '../src/tui/keys.js'
import { markdown } from '../src/tui/markdown.js'
import { printable, strip, width } from '../src/tui/text.js'

const key = (name: string, more: Partial<Key> = {}): Key => ({ type: 'key', name, ctrl: false, alt: false, shift: false, ...more }) as Key

test('variables survive being edited as a .env file', () => {
  const vars = { PLAIN: 'abc/1.2', SPACED: 'a b # c', QUOTED: 'say "hi" \\ there', LINES: 'one\ntwo', EMPTY: '', DOLLAR: "$x 'y'" }
  expect(fromEnvFile(toEnvFile(vars))).toEqual(vars)
  expect(fromEnvFile("# note\nexport A='x y'\n\nB=plain # why\nC=a#b\n")).toEqual({ A: 'x y', B: 'plain', C: 'a#b' })
  // Saving would lose it, so it's refused.
  expect(() => fromEnvFile('A=1\nnot a variable\n')).toThrow('Line 2')
  expect(() => fromEnvFile('A="one" two')).toThrow('Line 1')
})

test('a diff shows what changed, with its lines numbered', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`)
  const after = before.with(9, 'changed')
  expect(diffTexts(before.join('\n'), after.join('\n'), 1)).toEqual([
    { kind: 'same', text: 'line 9', line: 9 },
    { kind: 'remove', text: 'line 10', line: 10 },
    { kind: 'add', text: 'changed', line: 10 },
    { kind: 'same', text: 'line 11', line: 11 },
  ])
  expect(diffTexts('', 'a\nb\n').map((line) => line.kind)).toEqual(['add', 'add'])
  expect(diffTexts('same\n', 'same\n')).toEqual([])
  expect(parseDiff('--- a/x\n+++ b/x\n@@ -3,2 +3,2 @@\n keep\n-old\n+new\n')).toEqual([
    { kind: 'same', text: 'keep', line: 3 },
    { kind: 'remove', text: 'old', line: 4 },
    { kind: 'add', text: 'new', line: 4 },
  ])
})

test('markdown fits the window, however it is cut off', () => {
  const source =
    '# Title\n\nSome **bold** text that goes on for a while, 日本語も.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| long cell here | x |\n\n```ts\nconst x = 1'
  for (let end = 0; end <= source.length; end++)
    for (const line of markdown(source.slice(0, end), 24)) expect(width(line)).toBeLessThanOrEqual(24)
  expect(strip(markdown('Use `a*b*c` and **this**', 80)[0]!)).toBe('Use a*b*c and this')
})

test('what an agent prints can’t drive the terminal', () => {
  const evil = 'ok\x1b]52;c;aGk=\x07\x1b[2J\x1b[?1049l\x9b31mend'
  // eslint-disable-next-line no-control-regex
  const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/
  for (const line of markdown(evil, 80)) expect(strip(line)).not.toMatch(controls)
  expect(strip(printable(evil))).not.toMatch(controls)
})

test('typing and Enter in one go picks what was typed, not what was drawn', () => {
  const picked: string[] = []
  const item = (label: string) => ({ label, run: () => picked.push(label) })
  const picker = new Picker({ title: 'Do', items: () => [item('Environment'), item('Settings')] }, () => {})
  picker.render(60, 20)
  for (const letter of 'set') picker.input(key(letter, { text: letter } as Partial<Key>))
  picker.input(key('enter'))
  expect(picked).toEqual(['Settings'])
})

test('the message box sends, runs Lunal’s commands, and sends the agent’s', () => {
  const onSend = vi.fn()
  const rename = vi.fn()
  const box = new Composer({
    placeholder: () => '',
    commands: () => [{ name: 'rename', run: rename }, { name: 'review' }],
    onSend,
    onError: () => {},
    draw: () => {},
  })
  const say = (text: string) => {
    box.editor.set(text)
    box.key(key('enter'))
  }
  say('fix it')
  expect(onSend).toHaveBeenLastCalledWith('fix it', [], false)
  say('/rename New name')
  expect(rename).toHaveBeenCalledWith('New name')
  say('/review')
  expect(onSend).toHaveBeenLastCalledWith('/review', [], false)
  // "\" then Enter: a new line.
  say('one\\')
  expect(box.text).toBe('one\n')
  expect(onSend).toHaveBeenCalledTimes(2)
})

test('without a terminal it says so, and --help works', async () => {
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [fileURLToPath(new URL('../dist/main.js', import.meta.url)), ...args]).then(
      (done) => ({ code: 0, ...done }),
      (error: { code: number; stdout: string; stderr: string }) => error,
    )
  const [help, bare, unknown] = await Promise.all([run('--help'), run(), run('nope')])
  expect(help.code).toBe(0)
  expect(help.stdout).toContain('Usage: lunal')
  expect(bare.code).toBe(1)
  expect(bare.stderr).toContain('opens in a terminal')
  expect(unknown.code).toBe(1)
})
