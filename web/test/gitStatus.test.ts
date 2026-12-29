import { describe, expect, test } from 'vitest'
import { changeStyle, diffTarget, parseTarget, remoteBranchRefs } from '../src/lib/gitStatus.ts'

describe('changeStyle', () => {
  test.each([
    ['??', 'U', 'Untracked'],
    ['UU', '!', 'Conflict'],
    ['AU', '!', 'Conflict'],
    ['A ', 'A', 'Added'],
    [' D', 'D', 'Deleted'],
    ['R ', 'R', 'Renamed'],
    [' M', 'M', 'Modified'],
    ['MM', 'M', 'Modified'],
  ])('%j → %s', (status, label, title) => {
    expect(changeStyle(status)).toMatchObject({ label, title })
  })
})

describe('diff targets', () => {
  test('round-trip a path and side, colons included', () => {
    for (const side of ['working', 'staged'] as const) {
      expect(parseTarget(diffTarget('src/a:b.ts', side))).toEqual({ path: 'src/a:b.ts', diff: side })
    }
  })

  test('a plain path is just a file', () => {
    expect(parseTarget('src/index.ts')).toEqual({ path: 'src/index.ts' })
  })
})

describe('branch picker', () => {
  test('keeps the full remote ref for checkout and the short name for display', () => {
    const refs = remoteBranchRefs(['main'], ['origin/HEAD', 'origin/main', 'origin/team/fix', 'upstream/other'])
    expect([...refs]).toEqual([
      ['team/fix', 'origin/team/fix'],
      ['other', 'upstream/other'],
    ])
  })

  test('prefers origin for duplicate names and never replaces a local branch', () => {
    const refs = remoteBranchRefs(['local'], ['fork/topic', 'origin/topic', 'origin/local', 'mirror/topic'])
    expect([...refs]).toEqual([['topic', 'origin/topic']])
  })
})
