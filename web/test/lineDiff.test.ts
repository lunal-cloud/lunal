import { describe, expect, it } from 'vitest'
import { lineDiff } from '../src/lib/lineDiff'

describe('lineDiff', () => {
  it('numbers changed lines in the old and the new version', () => {
    expect(lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual({
      added: 2,
      removed: 1,
      hunks: [
        {
          line: 1,
          lines: [
            { kind: 'same', text: 'a', old: 1, now: 1 },
            { kind: 'gone', text: 'b', old: 2 },
            { kind: 'new', text: 'B', now: 2 },
            { kind: 'same', text: 'c', old: 3, now: 3 },
            { kind: 'new', text: 'd', now: 4 },
          ],
        },
      ],
    })
  })

  it('shows a new file as added, without the missing newline as a line', () => {
    expect(lineDiff('', 'hello')).toEqual({ added: 1, removed: 0, hunks: [{ line: 1, lines: [{ kind: 'new', text: 'hello', now: 1 }] }] })
  })

  it('shows a deleted file as removed, from line 1', () => {
    expect(lineDiff('x\n', '')).toEqual({ added: 0, removed: 1, hunks: [{ line: 1, lines: [{ kind: 'gone', text: 'x', old: 1 }] }] })
  })

  it('keeps far-apart changes in separate parts', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `${i}`)
    const changed = lines.map((line, i) => (i === 2 || i === 35 ? 'x' : line))
    expect(lineDiff(lines.join('\n'), changed.join('\n'))?.hunks.map((hunk) => hunk.line)).toEqual([1, 33])
  })
})
