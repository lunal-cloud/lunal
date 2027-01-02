/*
 * Whether an environment's form differs from what's saved. Both sides are
 * reduced to what a save would send, so typing something and undoing it, or a
 * row added and left empty, isn't a change.
 */

interface VarRow {
  key: string
  value: string
  /** Untouched since it was loaded: left blank, it keeps its value. */
  saved: boolean
  /** '' shared, else the repo and file it's for. */
  repo: string
}

export interface EnvironmentFields {
  name: string
  repoRows: { fullName: string; branch: string }[]
  setupScript: string
  updateScript: string
  startScript: string
  newBranchPerTask: boolean
  startDuringSetup: boolean
  repoScripts: Record<string, { setup: string; update: string; start?: string }>
  vars: VarRow[]
}

/** The saved variables by place and name. A value is undefined until it's loaded. */
export type SavedVars = ReadonlyMap<string, string | undefined>
export const savedVarKey = (repo: string, name: string) => `${repo}\n${name}`

/**
 * What a save sends for a variable: null keeps its saved value, else the value
 * (an empty string clears it). A row left untouched is as it's saved, even
 * blank; one edited to something else, empty included, is sent.
 */
export const savedVarValue = (row: VarRow, saved: SavedVars): string | null => {
  const place = savedVarKey(row.repo, row.key.trim())
  const same = saved.has(place) && ((row.saved && !row.value) || row.value === saved.get(place))
  return same ? null : row.value
}

/** The form as one string: equal strings, nothing to save. */
export const environmentKey = (fields: EnvironmentFields, saved: SavedVars) =>
  JSON.stringify({
    name: fields.name.trim(),
    repos: fields.repoRows.filter((row) => row.fullName).map((row) => [row.fullName, row.branch.trim()]),
    scripts: [fields.setupScript, fields.updateScript, fields.startScript],
    newBranchPerTask: fields.newBranchPerTask,
    startDuringSetup: fields.startDuringSetup,
    repoScripts: Object.entries(fields.repoScripts)
      .map(([place, { setup, update, start = '' }]) => [place, setup, update, start])
      .filter(([, ...scripts]) => scripts.some((script) => script!.trim()))
      .sort(([a], [b]) => a!.localeCompare(b!)),
    vars: fields.vars
      .filter((row) => row.key.trim())
      .map((row) => [savedVarKey(row.repo, row.key.trim()), savedVarValue(row, saved)] as const)
      .sort(([a], [b]) => a!.localeCompare(b!)),
  })
