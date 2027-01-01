import { describe, expect, test } from 'vitest'
import { diffModelPaths, draftAfterSave, draftFromEditor, editorModelPath, shownDraft } from '../src/lib/editorDraft'

describe('editor drafts', () => {
  test('a save clears the draft only when nothing newer was typed meanwhile', () => {
    expect(draftAfterSave('saved text', 'saved text')).toBeNull()
    expect(draftAfterSave('saved text plus more', 'saved text')).toBe('saved text plus more')
  })

  test('the editor shows the draft while editing, else the saved text', () => {
    expect(shownDraft('edited', 'saved')).toBe('edited')
    expect(shownDraft(null, 'saved')).toBe('saved')
    expect(shownDraft(null, null)).toBe('')
    // Revert (draft = null) brings the saved text back to the editor.
    expect(shownDraft(draftAfterSave(null, 'saved'), 'saved')).toBe('saved')
  })

  test('revert does not leave a ghost draft when the diff editor echoes the saved text back', () => {
    // DiffCodeEditor's model listener fires onChange when the Revert prop update reaches Monaco.
    const afterRevert = draftFromEditor('saved text', 'saved text')
    expect(afterRevert).toBeNull()
    expect(draftAfterSave(afterRevert, 'saved text')).toBeNull()
    // A saved content update then shows through instead of a stale draft.
    expect(shownDraft(afterRevert, 'newer saved text')).toBe('newer saved text')
    // Typing real changes still keeps a draft.
    expect(draftFromEditor('saved text!', 'saved text')).toBe('saved text!')
    expect(draftFromEditor('anything', null)).toBe('anything')
  })

  test('Monaco models are scoped per task, so undo history does not cross tasks', () => {
    expect(editorModelPath('task-a', 'package.json')).toMatch(/^lunal:\/\/file\/[0-9a-f]+\/package\.json$/)
    expect(editorModelPath('task-b', 'package.json')).not.toBe(editorModelPath('task-a', 'package.json'))
    // A slash in a task id is hex-encoded, so it can't collide with another task's path under Uri.parse.
    expect(editorModelPath('a/b', 'c')).not.toBe(editorModelPath('a', 'b/c'))
    expect(editorModelPath('t', 'a b')).not.toBe(editorModelPath('t', 'a%20b'))
    const a = diffModelPaths('task-a', 'package.json', 'working', '1')
    const b = diffModelPaths('task-b', 'package.json', 'working', '1')
    expect(a.original).not.toBe(a.modified)
    expect(a.original).not.toBe(b.original)
    expect(a.modified).not.toBe(b.modified)
    expect(diffModelPaths('a/b', 'c', 'working', '1').modified).not.toBe(diffModelPaths('a', 'b/c', 'working', '1').modified)
    // Working and staged diffs of the same file, and remounts, use distinct models.
    expect(diffModelPaths('t', 'f', 'working', '1').modified).not.toBe(diffModelPaths('t', 'f', 'staged', '1').modified)
    expect(diffModelPaths('t', 'f', 'working', '1').modified).not.toBe(diffModelPaths('t', 'f', 'working', '2').modified)
  })
})
