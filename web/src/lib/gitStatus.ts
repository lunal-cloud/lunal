/** Git porcelain code → its letter, name and color. */
export const changeStyle = (status: string) => {
  if (status === '??') return { label: 'U', title: 'Untracked', className: 'text-success' }
  if (status.includes('U')) return { label: '!', title: 'Conflict', className: 'text-danger' }
  if (status.includes('A')) return { label: 'A', title: 'Added', className: 'text-success' }
  if (status.includes('D')) return { label: 'D', title: 'Deleted', className: 'text-danger' }
  if (status.includes('R')) return { label: 'R', title: 'Renamed', className: 'text-info' }
  return { label: 'M', title: 'Modified', className: 'text-warning' }
}

/*
 * What the editor has open, as one string: a file's path, or a file's
 * changes as a diff: "working" (the index against the file now, the
 * working tree) or "staged" (the last commit against the index).
 */
export type DiffSide = 'working' | 'staged'
const DIFF = '\u0000diff:'

export const diffTarget = (path: string, side: DiffSide) => `${DIFF}${side}:${path}`

export const parseTarget = (target: string): { path: string; diff?: DiffSide } => {
  if (!target.startsWith(DIFF)) return { path: target }
  const rest = target.slice(DIFF.length)
  const colon = rest.indexOf(':')
  return { diff: rest.slice(0, colon) as DiffSide, path: rest.slice(colon + 1) }
}

/** The branch picker shows a local name, but checkout needs the remote to set up tracking. */
export const remoteBranchRefs = (branches: string[], remoteBranches: string[]) => {
  const local = new Set(branches)
  const refs = new Map<string, string>()
  for (const ref of remoteBranches) {
    const name = ref.replace(/^[^/]+\//, '')
    if (name === 'HEAD' || local.has(name)) continue
    if (!refs.has(name) || ref.startsWith('origin/')) refs.set(name, ref)
  }
  return refs
}
