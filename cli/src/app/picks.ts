import type { AgentCommand, AgentModel } from '@lunal/shared'
import type { AgentInfo, Credential, Environment, Os, ProviderInfo, SizeOption } from '../api/types.js'
import { prefs } from '../config.js'
import { data } from '../data.js'

/* What tasks can run with, and what one starts with: the same rules as the web app's New task page. */

export const OS_NAMES: Record<Os, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' }
export const ACCESS = [
  { value: 'full', label: 'Full access', hint: 'never asks' },
  { value: 'confirm', label: 'Ask first', hint: 'before commands and edits' },
  { value: 'plan', label: 'Plan only', hint: 'reads, changes nothing' },
] as const
export const accessLabel = () => ACCESS.find((option) => option.value === prefs.access)?.label ?? 'Full access'
export const effortLabel = (effort: string) => (effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1))

export const keysOf = (kind: 'AGENT' | 'SANDBOX') =>
  (data.credentials.get() ?? []).filter((key) => key.kind === kind && key.status === 'VALID')
const keyOf = (id: string | null | undefined) => data.credentials.get()?.find((key) => key.id === id)

export const providerName = (id: string) =>
  [...(data.providers.get() ?? []), ...(data.agents.get() ?? [])].find((one) => one.id === id)?.name ?? id

/** The agent's name; with the key's own, to tell apart two keys for the same agent. */
export const keyLabel = (key: Credential) => {
  const name = providerName(key.provider)
  const shared = keysOf(key.kind).filter((other) => other.provider === key.provider).length > 1
  return shared && key.label.trim().toLowerCase() !== name.toLowerCase() ? `${name} · ${key.label}` : name
}
export const agentLabel = (credentialId: string | null | undefined) => {
  const key = keyOf(credentialId)
  return key ? keyLabel(key) : 'Agent'
}

const isDefault = (model: AgentModel) => /^(?:default)?$/i.test(model.id.trim()) || /^default(?:\s*\(.+\))?$/i.test(model.label.trim())

/** The agent behind a key, with the models that key's account has. */
export const agentFor = (credentialId: string | null | undefined): (AgentInfo & { replacement?: string }) | undefined => {
  const key = keyOf(credentialId)
  const agent = data.agents.get()?.find((one) => one.id === key?.provider)
  if (!agent || !key) return undefined
  const listed = key.models ?? []
  const models = listed.filter((model) => !isDefault(model))
  const replacement = listed
    .filter(isDefault)
    .map((alias) => /^default\s*\((.+)\)$/i.exec(alias.label.trim())?.[1]?.toLowerCase())
    .map((name) => models.find((model) => model.label.toLowerCase() === name)?.id)
    .find(Boolean)
  return { ...agent, models, replacement }
}

export const modelOf = (agent: ReturnType<typeof agentFor>, id: string | null | undefined): AgentModel | undefined => {
  const wanted = id ?? ''
  const { models = [], replacement } = agent ?? {}
  return (
    models.find((model) => model.id === wanted) ??
    models.find((model) => model.aliases?.includes(wanted)) ??
    models.find((model) => model.id === replacement) ??
    models[0]
  )
}

export const effortsOf = (agent: ReturnType<typeof agentFor>, model: AgentModel | undefined, wanted: string | null | undefined) => {
  const efforts = model?.efforts ?? agent?.efforts ?? []
  const own = model?.defaultEffort ?? agent?.defaultEffort
  const fallback = own && efforts.includes(own) ? own : efforts.includes('medium') ? 'medium' : (efforts[0] ?? '')
  return { efforts, effort: wanted && efforts.includes(wanted) ? wanted : fallback }
}

export const commandsOf = (credentialId: string | null | undefined): AgentCommand[] => {
  const key = keyOf(credentialId)
  return key?.commands?.length ? key.commands : (data.agents.get()?.find((agent) => agent.id === key?.provider)?.commands ?? [])
}

/** What was picked for the next new task; the saved defaults fill in the rest. They last while Lunal is open. */
export const picked: { agent?: string; model?: string; effort?: string; sandbox?: string; size?: string; branch?: string; os: Os } = {
  os: 'linux',
}

const firstOf = (keys: Credential[], ...ids: (string | null | undefined)[]) => {
  for (const id of ids) {
    const key = keys.find((one) => one.id === id)
    if (key) return key
  }
  return keys[0]
}

export interface NewTaskPicks {
  environment?: Environment
  branch: string
  ownBranch: string
  agentKey?: Credential
  agent: ReturnType<typeof agentFor>
  model?: AgentModel
  efforts: string[]
  effort: string
  sandboxKey?: Credential
  provider?: ProviderInfo
  os: Os
  sizes: SizeOption[]
  size?: SizeOption
  machine: string
}

export const machineLabel = (machine: { cpus: number; memoryGB: number }) => `${machine.cpus} CPU / ${machine.memoryGB} GB`

export const newTaskPicks = (): NewTaskPicks => {
  const defaults = data.settings.get()?.defaults
  const environments = data.environments.get() ?? []
  const environment = environments.find((one) => one.id === prefs.environmentId) ?? environments[0]
  const repo = environment?.repos[0]
  const ownBranch = repo ? (repo.baseBranch ?? data.branches(repo.fullName).get()?.defaultBranch ?? '') : ''
  const agentKey = firstOf(keysOf('AGENT'), picked.agent, defaults?.agentCredentialId)
  const agent = agentFor(agentKey?.id)
  const model = modelOf(agent, picked.model ?? defaults?.model)
  const { efforts, effort } = effortsOf(agent, model, picked.effort ?? defaults?.effort)
  const sandboxKey = firstOf(keysOf('SANDBOX'), picked.sandbox, defaults?.sandboxCredentialId)
  const provider = data.providers.get()?.find((one) => one.id === sandboxKey?.provider)
  const own = sandboxKey && data.sizes(sandboxKey.id).get()
  const known = own ?? provider
  const platform =
    picked.os === 'linux' || own?.lockedPlatforms?.[picked.os] ? undefined : provider?.platforms?.find((one) => one.os === picked.os)
  const os: Os = platform?.os ?? 'linux'
  const sizes = !platform
    ? (known?.sizes ?? [])
    : platform.sizes
      ? (known?.sizes ?? []).map((size) =>
          size.unavailable || platform.sizes!.includes(size.id) ? size : { ...size, unavailable: `Not on ${OS_NAMES[os]}` },
        )
      : []
  const free = sizes.filter((size) => !size.unavailable)
  const size = free.find((one) => one.id === picked.size) ?? free.find((one) => one.id === defaults?.size) ?? free[0]
  const fixed = platform ? undefined : known?.fixedSize
  const machine = platform && !platform.sizes ? (platform.fixedLabel ?? '') : size ? machineLabel(size) : fixed ? machineLabel(fixed) : ''
  return {
    environment,
    branch: picked.branch || ownBranch,
    ownBranch,
    agentKey,
    agent,
    model,
    efforts,
    effort,
    sandboxKey,
    provider,
    os,
    sizes,
    size,
    machine,
  }
}

/** What core is sent for where and with what it runs. */
export const placeOf = (picks: NewTaskPicks) => ({
  environmentId: picks.environment!.id,
  branch: picks.branch && picks.branch !== picks.ownBranch ? picks.branch : undefined,
  sandboxCredentialId: picks.sandboxKey?.id,
  agentCredentialId: picks.agentKey?.id,
  size: picks.size?.id,
  os: picks.os === 'linux' ? undefined : picks.os,
})
