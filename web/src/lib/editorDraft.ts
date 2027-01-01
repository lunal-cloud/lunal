/** After saving `saved`, clear the draft only if nothing newer was typed during the save. */
export const draftAfterSave = (current: string | null, saved: string) => (current === saved ? null : current)

/** The draft from an editor change: text equal to what's saved is not a draft (no ghost after Revert). */
export const draftFromEditor = (next: string, saved: string | null | undefined) => (next === saved ? null : next)

/** What the editor shows: the draft while editing, otherwise the saved text. */
export const shownDraft = (draft: string | null, saved: string | null | undefined) => draft ?? saved ?? ''

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')
// Hex has no slash, so Monaco's Uri.parse can't turn an encoded task id into extra path segments.
const encodePart = (value: string) => Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, '0')).join('')

/** Monaco model URI per task and file, so two tasks with the same path don't share undo history. */
export const editorModelPath = (taskId: string, path: string) => `lunal://file/${encodePart(taskId)}/${encodePath(path)}`

/** Original and modified Monaco model URIs per task, diff side and mount. */
export const diffModelPaths = (taskId: string, path: string, side: string, view: string) => {
  const scope = `${encodePart(taskId)}/${encodePart(side)}/${encodePart(view)}`
  return {
    original: `lunal://diff-original/${scope}/${encodePath(path)}`,
    modified: `lunal://diff-modified/${scope}/${encodePath(path)}`,
  }
}
