import { useState } from 'react'
import { type Settings, useUpdateSettings } from '@/hooks/useSettings'
import { apiErrorMessage } from '@/lib/api'
import { haptics, notify } from '@/lib/feedback'

/** The settings edited on a screen and saved together. */
export type SettingsDraft = Partial<Pick<Settings, 'sandboxIdleMinutes' | 'sandboxDeleteDays' | 'prepareAhead' | 'branchPrefix'>> & {
  defaults?: Partial<Settings['defaults']>
}

/** What a save would send: only what differs from what's saved, or null when nothing does. */
const changesIn = (saved: Settings, draft: SettingsDraft): SettingsDraft | null => {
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

/** A screen's changes to the settings, kept here until they're saved (its SaveBar) or discarded. */
export const useSettingsDraft = (saved: Settings | undefined) => {
  const update = useUpdateSettings()
  const [draft, setDraft] = useState<SettingsDraft>({})
  const changes = saved ? changesIn(saved, draft) : null
  return {
    settings: saved && { ...saved, ...draft, defaults: { ...saved.defaults, ...draft.defaults } },
    change: (next: SettingsDraft) => setDraft((all) => ({ ...all, ...next, defaults: { ...all.defaults, ...next.defaults } })),
    bar: {
      open: !!changes,
      saving: update.isPending,
      onDiscard: () => setDraft({}),
      onSave: () => {
        if (!changes || update.isPending) return
        update.mutate(changes, {
          onSuccess: () => {
            // Unless something changed again meanwhile.
            setDraft((all) => (all === draft ? {} : all))
            haptics.success()
          },
          onError: (error) => {
            haptics.error()
            notify("Couldn't save", apiErrorMessage(error))
          },
        })
      },
    },
  }
}
