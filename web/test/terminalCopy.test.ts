import { expect, test } from 'vitest'
import { copiedText } from '../src/lib/terminalCopy'

const base64 = (text: string) => Buffer.from(text).toString('base64')

test('an app can copy, and not read what’s copied', () => {
  expect(copiedText(`c;${base64('a line\nand 你好 😀')}`)).toBe('a line\nand 你好 😀')
  expect(copiedText(`;${base64('tmux')}`)).toBe('tmux')
  for (const not of ['c;?', 'c;', '', 'c;not base64!', `c;${base64('x'.repeat(2 * 1024 * 1024))}`]) expect(copiedText(not)).toBeNull()
  expect(copiedText(`c;${Buffer.from([0xff, 0xfe, 0xfd]).toString('base64')}`)).toBeNull()
})
