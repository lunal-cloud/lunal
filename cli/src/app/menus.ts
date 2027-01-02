import type { AgentModel } from '@lunal/shared'
import type { Credential } from '../api/types.js'
import { prefs, savePrefs } from '../config.js'
import { data } from '../data.js'
import type { App } from './app.js'
import { connect } from './connections.js'
import { editEnvironment, newEnvironment } from './environments.js'
import type { PickItem } from './overlays.js'
import { ACCESS, effortLabel, keyLabel, keysOf, machineLabel, newTaskPicks, OS_NAMES, picked } from './picks.js'

/* The pickers for what a task runs with. */

const limitHint = (key: Credential) => {
  const window = key.limits?.windows[0]
  return window ? `${window.label} ${Math.round(window.usedPercent)}% used` : undefined
}

export const pickAgent = (app: App, current: string | undefined, onPick: (id: string) => void, options: { only?: string } = {}) =>
  app.pick({
    title: 'Agent',
    items: () => {
      const keys = keysOf('AGENT').filter((key) => !options.only || key.provider === options.only)
      const others = options.only ? [] : (data.agents.get() ?? []).filter((agent) => !keys.some((key) => key.provider === agent.id))
      return [
        ...keys.map((key) => ({
          label: keyLabel(key),
          hint: limitHint(key),
          section: 'Connected',
          current: key.id === current,
          run: () => onPick(key.id),
        })),
        ...others.map((agent) => ({
          label: agent.name,
          hint: 'connect',
          section: 'Connect an agent',
          run: () => connect(app, 'AGENT', agent, (key) => onPick(key.id)),
        })),
      ]
    },
  })

export const pickModel = (app: App, models: AgentModel[], current: string | undefined, onPick: (id: string) => void, finding = false) =>
  app.pick({
    title: 'Model',
    empty: finding ? 'Finding this account’s models…' : 'No models listed yet: they come after this agent’s first task.',
    items: () =>
      models.map((model) => ({
        label: model.label,
        hint: model.description,
        words: model.id,
        current: model.id === current,
        run: () => onPick(model.id),
      })),
  })

export const pickEffort = (app: App, efforts: string[], current: string, onPick: (effort: string) => void) =>
  app.pick({
    title: 'Effort',
    empty: 'This model has no effort levels.',
    items: () => efforts.map((effort) => ({ label: effortLabel(effort), current: effort === current, run: () => onPick(effort) })),
  })

export const pickAccess = (app: App) =>
  app.pick({
    title: 'Access',
    items: () =>
      ACCESS.map(({ value, label, hint }) => ({ label, hint, current: value === prefs.access, run: () => savePrefs({ access: value }) })),
  })
/** Shift+Tab: the next one. */
export const nextAccess = (app: App) => {
  const next = ACCESS[(ACCESS.findIndex(({ value }) => value === prefs.access) + 1) % ACCESS.length]!
  savePrefs({ access: next.value })
  app.say(`${next.label}: ${next.hint}`)
}

export const pickEnvironment = (app: App) =>
  app.pick({
    title: 'Environment',
    empty: 'No environments yet.',
    items: () => {
      const list = data.environments.get() ?? []
      const current = newTaskPicks().environment?.id
      const choose = (id: string) => {
        picked.branch = undefined
        savePrefs({ environmentId: id })
      }
      return [
        ...list.map((one) => ({
          label: one.name,
          hint: one.repos.map((repo) => repo.fullName).join(', ') || 'No repo',
          section: 'Yours',
          current: one.id === current,
          run: () => choose(one.id),
        })),
        { label: 'New environment…', section: 'More', run: () => newEnvironment(app, (made) => choose(made.id)) },
        ...(current ? [{ label: 'Edit this one…', section: 'More', run: () => editEnvironment(app, current) }] : []),
      ]
    },
  })

export const pickBranch = (app: App, repo: string, current: string, onPick: (branch: string) => void) =>
  app.pick({
    title: `Branch of ${repo}`,
    placeholder: 'Find a branch',
    empty: data.branches(repo).data ? 'No branch by that name.' : 'Loading branches…',
    items: () =>
      (data.branches(repo).get()?.branches ?? []).map((branch) => ({
        label: branch,
        current: branch === current,
        run: () => onPick(branch),
      })),
  })

export const pickSandbox = (app: App, current: string | undefined, onPick: (id: string) => void) =>
  app.pick({
    title: 'Sandbox',
    items: () => {
      const keys = keysOf('SANDBOX')
      return [
        ...keys.map((key) => ({ label: keyLabel(key), section: 'Connected', current: key.id === current, run: () => onPick(key.id) })),
        ...(data.providers.get() ?? [])
          .filter((provider) => !keys.some((key) => key.provider === provider.id))
          .map((provider) => ({
            label: provider.name,
            hint: 'connect',
            section: 'Connect a provider',
            run: () => connect(app, 'SANDBOX', provider, (key) => onPick(key.id)),
          })),
      ]
    },
  })

/** The machine: its system where there's a choice, then its size. */
export const pickMachine = (app: App) =>
  app.pick({
    title: 'Machine',
    empty: 'This provider has one size.',
    items: (): PickItem[] => {
      const picks = newTaskPicks()
      const locked = (picks.sandboxKey && data.sizes(picks.sandboxKey.id).data?.lockedPlatforms) ?? {}
      const systems = picks.provider?.platforms?.length ? (['linux', ...picks.provider.platforms.map(({ os }) => os)] as const) : []
      return [
        ...picks.sizes.map((size) => ({
          label: machineLabel(size),
          hint: size.unavailable,
          off: !!size.unavailable,
          section: 'Size',
          current: size.id === picks.size?.id,
          run: () => void (picked.size = size.id),
        })),
        ...systems.map((os) => ({
          label: OS_NAMES[os],
          hint: locked[os] ?? picks.provider?.platforms?.find((one) => one.os === os)?.note,
          off: !!locked[os],
          section: 'System',
          current: os === picks.os,
          run: () => void (picked.os = os),
        })),
      ]
    },
  })
