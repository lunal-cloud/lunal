import { describe, expect, test } from 'vitest'
import dotenv from 'dotenv'
import { toDotenv } from './dotenv.js'

const roundTrip = (value: string) => dotenv.parse(toDotenv({ K: value })).K

describe('toDotenv', () => {
  test('handles plain values', () => {
    expect(roundTrip('abc123_XYZ-token.value')).toBe('abc123_XYZ-token.value')
  })

  test('handles empty string values', () => {
    expect(roundTrip('')).toBe('')
  })

  test('handles values with spaces', () => {
    expect(roundTrip('hello world from lunal')).toBe('hello world from lunal')
  })

  test('handles values containing #', () => {
    expect(roundTrip('prefix # not a comment')).toBe('prefix # not a comment')
    expect(roundTrip('#leading-hash')).toBe('#leading-hash')
  })

  test('handles each quote character individually', () => {
    expect(roundTrip("it's a value")).toBe("it's a value")
    expect(roundTrip('say "hello"')).toBe('say "hello"')
    expect(roundTrip('use `backticks` here')).toBe('use `backticks` here')
  })

  test('handles values containing all three quote characters', () => {
    const allQuotes = `single ' double " and backtick \` together`
    expect(roundTrip(allQuotes)).toBe(allQuotes)
  })

  test('handles multiline values with each quote type', () => {
    const withSingle = "line 1\nit's line 2\nline 3"
    const withDouble = 'line 1\nsay "hi"\nline 3'
    const withBacktick = 'line 1\n`code`\nline 3'

    expect(roundTrip(withSingle)).toBe(withSingle)
    expect(roundTrip(withDouble)).toBe(withDouble)
    expect(roundTrip(withBacktick)).toBe(withBacktick)
  })

  test('preserves literal \\n sequences in multiline values', () => {
    const literalNewlineValue = '{\n  "key": "line1\\nline2"\n}'
    expect(roundTrip(literalNewlineValue)).toBe(literalNewlineValue)
    expect(roundTrip('a\\nb\nc')).toBe('a\\nb\nc')
  })

  test('normalizes CRLF line endings to LF', () => {
    const crlfInput = 'first line\r\nsecond line\r\nthird line'
    expect(toDotenv({ K: crlfInput })).toBe('K="first line\\nsecond line\\nthird line"\n')
    expect(roundTrip(crlfInput)).toBe('first line\nsecond line\nthird line')
  })

  test('handles values with a lone CR character', () => {
    expect(roundTrip('before\rafter')).toBe('before\rafter')
  })
})
