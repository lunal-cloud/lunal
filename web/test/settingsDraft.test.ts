import { describe, expect, test } from 'vitest'
import type { Settings } from '../src/hooks/useSettings'
import { settingsChanges } from '../src/lib/settingsDraft'

const saved = {
  sandboxIdleMinutes: 15,
  sandboxDeleteDays: 7,
  prepareAhead: true,
  branchPrefix: 'lunal/',
  defaults: { agentCredentialId: null, model: 'a', effort: null, sandboxCredentialId: null, size: null },
} as Settings

describe('what a settings page would save', () => {
  test('nothing, when nothing differs or it was put back', () => {
    expect(settingsChanges(saved, {})).toBeNull()
    expect(settingsChanges(saved, { prepareAhead: true })).toBeNull()
    expect(settingsChanges(saved, { sandboxIdleMinutes: 15, branchPrefix: ' lunal/ ', defaults: { model: 'a', size: null } })).toBeNull()
  })
  test('only what differs, together', () => {
    expect(settingsChanges(saved, { prepareAhead: false })).toEqual({ prepareAhead: false })
    expect(
      settingsChanges(saved, { sandboxIdleMinutes: 30, sandboxDeleteDays: 7, branchPrefix: '', defaults: { model: null, effort: null } }),
    ).toEqual({
      sandboxIdleMinutes: 30,
      branchPrefix: '',
      defaults: { model: null },
    })
  })
})
