import type { Settings } from '@/hooks/useSettings'

/** The settings edited on a page and saved together. */
export type SettingsDraft = Partial<Pick<Settings, 'sandboxIdleMinutes' | 'sandboxDeleteDays' | 'prepareAhead' | 'branchPrefix'>> & {
  defaults?: Partial<Settings['defaults']>
}

/** What a save would send: only what differs from what's saved, or null when nothing does. */
export const settingsChanges = (saved: Settings, draft: SettingsDraft): SettingsDraft | null => {
  const changes: SettingsDraft = {}
  for (const key of ['sandboxIdleMinutes', 'sandboxDeleteDays'] as const)
    if (draft[key] !== undefined && draft[key] !== saved[key]) changes[key] = draft[key]
  if (draft.prepareAhead !== undefined && draft.prepareAhead !== saved.prepareAhead) changes.prepareAhead = draft.prepareAhead
  const prefix = draft.branchPrefix?.trim()
  if (prefix !== undefined && prefix !== saved.branchPrefix) changes.branchPrefix = prefix
  const defaults = Object.entries(draft.defaults ?? {}).filter(
    ([key, value]) => value !== undefined && value !== saved.defaults[key as keyof Settings['defaults']],
  )
  if (defaults.length) changes.defaults = Object.fromEntries(defaults)
  return Object.keys(changes).length ? changes : null
}
