import { expect, test } from 'vitest'
import { cutText } from '../src/lib/cutText'

const width = (text: string) => Array.from(text).length

test('cuts only what doesn’t fit, with two dots', () => {
  expect(cutText('Terminal 1', 10, width)).toBe('Terminal 1')
  expect(cutText('user@instabox', 10, width)).toBe('user@ins..')
  expect(cutText('New  Tab here', 6, width)).toBe('New..')
  expect(cutText('👋👋👋👋', 3, width)).toBe('👋..')
})
