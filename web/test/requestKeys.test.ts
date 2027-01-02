import type { UserRequest } from '@lunal/shared'
import { expect, test } from 'vitest'
import { answerFor } from '../src/lib/requestKeys'

const permission: UserRequest = { id: 'r', kind: 'permission', action: 'shell', summary: 'rm -rf build' }
const choice: UserRequest = {
  id: 'c',
  kind: 'choice',
  question: 'Which?',
  options: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
  ],
  multiple: false,
}
const key = (name: string, more: object = {}) => ({
  key: name,
  repeat: false,
  defaultPrevented: false,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...more,
})
const nothing = { typing: false, control: false }

test('Enter allows and Esc denies; digits pick an option', () => {
  expect(answerFor(key('Enter'), permission, nothing)).toBe('allow')
  expect(answerFor(key('Escape'), permission, nothing)).toBe('deny')
  expect(answerFor(key('1'), permission, nothing)).toBeNull()
  expect(answerFor(key('2'), choice, nothing)).toEqual({ option: 'b' })
  expect(answerFor(key('3'), choice, nothing)).toBeNull()
  expect(answerFor(key('Enter'), choice, nothing)).toBeNull()
})

test('on a button, Enter is that button’s: with Deny focused, it doesn’t allow', () => {
  const button = { typing: false, control: true }
  expect(answerFor(key('Enter'), permission, button)).toBeNull()
  expect(answerFor(key('Escape'), permission, button)).toBe('deny')
  expect(answerFor(key('1'), choice, button)).toEqual({ option: 'a' })
})

test.each([{ repeat: true }, { defaultPrevented: true }, { isComposing: true }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }])(
  'Enter with %j isn’t an answer',
  (more) => expect(answerFor(key('Enter', more), permission, nothing)).toBeNull(),
)

test('nor is anything typed into a field', () => {
  for (const name of ['Enter', 'Escape']) expect(answerFor(key(name), permission, { typing: true, control: true })).toBeNull()
})
