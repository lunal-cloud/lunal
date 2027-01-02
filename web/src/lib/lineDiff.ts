import { structuredPatch } from 'diff'

/** A line of a file's changes, with its number in the old and the new version. */
export interface DiffLine {
  kind: 'same' | 'gone' | 'new'
  text: string
  old?: number
  now?: number
}

export interface DiffHunk {
  /** Where it starts in the new version. */
  line: number
  lines: DiffLine[]
}

export interface LineDiff {
  hunks: DiffHunk[]
  added: number
  removed: number
}

/** The changed lines, with three around each. Null when too much changed to compare without freezing the window. */
export const lineDiff = (original: string, modified: string): LineDiff | null => {
  const patch = structuredPatch('', '', original, modified, undefined, undefined, { context: 3, timeout: 300 })
  if (!patch) return null
  let added = 0
  let removed = 0
  const hunks = patch.hunks.map((hunk): DiffHunk => {
    let old = hunk.oldStart
    let now = hunk.newStart
    const lines = hunk.lines
      // "\ No newline at end of file".
      .filter((line) => !line.startsWith('\\'))
      .map((line): DiffLine => {
        const text = line.slice(1)
        if (line[0] === '-') {
          removed++
          return { kind: 'gone', text, old: old++ }
        }
        if (line[0] === '+') {
          added++
          return { kind: 'new', text, now: now++ }
        }
        return { kind: 'same', text, old: old++, now: now++ }
      })
    return { line: Math.max(1, hunk.newStart), lines }
  })
  return { hunks, added, removed }
}
